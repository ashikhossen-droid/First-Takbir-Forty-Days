import json
import os
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

from db import DB_PATH, init_db
from server import AppHandler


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
            return resp.status, json.loads(raw.decode("utf-8"))
        return resp.status, raw


def main():
    if os.path.exists(DB_PATH):
        os.remove(DB_PATH)
    init_db()

    server = ThreadingHTTPServer(("127.0.0.1", 0), AppHandler)
    port = server.server_address[1]
    base_url = f"http://127.0.0.1:{port}"
    th = threading.Thread(target=server.serve_forever, daemon=True)
    th.start()

    try:
        # 1. Static & PWA asset serving checks
        st, html = req(base_url, "/")
        assert st == 200 and b"First Takbir 40 Days" in html
        st, admin_html = req(base_url, "/admin/")
        assert st == 200 and b"First Takbir 40 Days" in admin_html
        st, icon_data = req(base_url, "/icons/icon-192.png")
        assert st == 200 and icon_data.startswith(b"\x89PNG")
        st, mf_data = req(base_url, "/manifest.json")
        assert st == 200 and mf_data["name"] == "First Takbir 40 Days" and any(
            "icon-512.png" in ic["src"] for ic in mf_data["icons"]
        )

        # 2. Batches list
        st, batches = req(base_url, "/api/batches")
        assert st == 200 and len(batches["batches"]) >= 3
        batch1_id = batches["batches"][0]["id"]

        # 3. Student registration requires OTP verification
        try:
            req(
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
            raise AssertionError("Should reject registration without OTP")
        except urllib.error.HTTPError as e:
            assert e.code == 400

        st, otp_res = req(
            base_url,
            "/api/auth/send-otp",
            method="POST",
            body={"contact": "tariqul@gmail.com"},
        )
        assert st == 200 and otp_res["demo_otp"]

        st, reg = req(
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
        assert st == 201 and reg["token"]
        s_token = reg["token"]

        # 4. Log First Takbir prayer + verify student CANNOT overwrite after locking
        st, pray_res = req(
            base_url,
            "/api/prayers/log",
            method="POST",
            token=s_token,
            body={
                "day_number": 1,
                "waqt": "fajr",
                "prayed_status": "jamaah_takbir",
                "got_first_takbir": 1,
                "prayed_time": "05:15",
                "dua_after": 1,
                "kalima_tasbih": 1,
                "description": "Alhamdulillah caught first takbir",
            },
        )
        assert st == 200 and pray_res["locked"] is True

        try:
            req(
                base_url,
                "/api/prayers/log",
                method="POST",
                token=s_token,
                body={
                    "day_number": 1,
                    "waqt": "fajr",
                    "prayed_status": "missed",
                    "got_first_takbir": 0,
                },
            )
            raise AssertionError("Student should not edit locked prayer")
        except urllib.error.HTTPError as e:
            assert e.code == 403

        # 5. Log 4-month checklist item (Month 4, Day 15) + short description
        st, _ = req(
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

        st, _ = req(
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

        # 6. Admin login, inspect batch counts & student checklist, create 30-question quiz
        st, adm = req(
            base_url,
            "/api/auth/login",
            method="POST",
            body={"contact": "admin@firsttakbir.org", "password": "admin123"},
        )
        assert st == 200 and adm["user"]["role"] == "admin"
        a_token = adm["token"]

        st, ov = req(base_url, "/api/admin/overview", token=a_token)
        assert st == 200 and ov["summary"]["total_students"] >= 2 and len(ov["recent_reasons"]) >= 1

        st, bkp_bytes = req(base_url, "/api/admin/backup", token=a_token)
        assert st == 200 and bkp_bytes.startswith(b"SQLite format 3")
        st, opt_res = req(base_url, "/api/admin/optimize", method="POST", token=a_token, body={})
        assert st == 200 and opt_res["ok"] is True

        st, sts = req(base_url, f"/api/admin/students?batch_id={batch1_id}", token=a_token)
        assert st == 200 and len(sts["students"]) >= 2
        sid = next(s["id"] for s in sts["students"] if s["contact"] == "tariqul@gmail.com")

        st, detail = req(base_url, f"/api/admin/students/{sid}", token=a_token)
        assert st == 200 and len(detail["prayers"]) == 1 and len(detail["checklist"]) == 1

        # Admin edits locked prayer
        st, _ = req(
            base_url,
            f"/api/admin/students/{sid}/prayer",
            method="POST",
            token=a_token,
            body={
                "day_number": 1,
                "waqt": "fajr",
                "prayed_status": "jamaah_late",
                "got_first_takbir": 0,
                "prayed_time": "05:22",
                "description": "Corrected by admin",
            },
        )
        assert st == 200
        st, detail_after = req(base_url, f"/api/admin/students/{sid}", token=a_token)
        assert detail_after["prayers"][0]["prayed_status"] == "jamaah_late"

        # Create resource + 30-question quiz
        st, res_pub = req(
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
        st, q_created = req(
            base_url,
            "/api/admin/quizzes",
            method="POST",
            token=a_token,
            body={"resource_id": res_pub["id"], "title_bn": "৩০ প্রশ্নের কুইজ", "questions": qs_30},
        )
        assert st == 201 and q_created["added_questions"] == 30

        # Student takes 30-question quiz
        st, q_data = req(base_url, f"/api/quizzes/{q_created['quiz_id']}", token=s_token)
        assert st == 200 and len(q_data["questions"]) == 30
        ans = {str(q["id"]): 0 for q in q_data["questions"]}
        st, graded = req(
            base_url,
            f"/api/quizzes/{q_created['quiz_id']}/submit",
            method="POST",
            token=s_token,
            body={"answers": ans},
        )
        assert st == 200 and graded["score"] == 30 and graded["total_questions"] == 30

        # Q&A + Scholar verify + CSV export
        st, qa_new = req(
            base_url,
            "/api/qa",
            method="POST",
            token=s_token,
            body={"title": "তাকবীরে উলা কখন পাওয়া হয়?", "question_text": "রুকুর আগে পেলে কি হবে?"},
        )
        assert st == 201
        st, _ = req(
            base_url,
            f"/api/admin/qa/{qa_new['id']}/answer",
            method="POST",
            token=a_token,
            body={"answer_text": "ইমামের তাকবীরে তাহরিমার সাথে শুরু করলে পূর্ণ তাকবীরে উলা পাওয়া যায়।", "scholar_verified": True},
        )
        assert st == 200
        st, duas_res = req(base_url, "/api/duas")
        assert st == 200 and len(duas_res["duas"]) >= 9
        st, q114 = req(base_url, "/quran114.js")
        assert st == 200 and b"QURAN_114_SURAHS" in q114

        st, _ = req(
            base_url,
            f"/api/admin/users/{sid}/role",
            method="POST",
            token=a_token,
            body={"role": "scholar"},
        )
        assert st == 200
        st, _ = req(
            base_url,
            f"/api/admin/users/{sid}/role",
            method="POST",
            token=a_token,
            body={"role": "student"},
        )
        assert st == 200

        st, csv_bytes = req(base_url, "/api/admin/export/csv", token=a_token)
        assert st == 200 and b"Tariqul Islam" in csv_bytes
        st, _ = req(
            base_url,
            f"/api/admin/qa/{qa_new['id']}/delete",
            method="POST",
            token=a_token,
            body={},
        )
        assert st == 200

        print("ALL E2E TESTS PASSED SUCCESSFULLY!")
    finally:
        server.shutdown()
        if os.path.exists(DB_PATH):
            os.remove(DB_PATH)
        init_db()


if __name__ == "__main__":
    main()
