(function () {
  "use strict";

  const API_BASE =
    window.location.port === "8000"
      ? ""
      : `${window.location.protocol}//${window.location.hostname}:8000`;

  const state = {
    lang: localStorage.getItem("ft_admin_lang") || "bn",
    theme: localStorage.getItem("ft_theme") || "light",
    token: localStorage.getItem("ft_admin_token") || "",
    batches: [],
    summary: {},
    recentReasons: [],
    needsAttention: [],
    students: [],
    selectedStudentDetail: null,
    resources: [],
    quizAttempts: [],
    qa: [],
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const el = $("admin-toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.add("hidden"), 2800);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function api(path, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (state.token) {
      headers["Authorization"] = `Bearer ${state.token}`;
    }
    if (options.body && typeof options.body === "object" && !(options.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.body);
    }
    const res = await fetch(`${API_BASE}${path}`, Object.assign({}, options, { headers }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((state.lang === "bn" ? data.error_bn || data.error : data.error) || "Request failed");
    }
    return data;
  }

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", state.theme);
    $("theme-toggle").textContent =
      state.theme === "dark"
        ? state.lang === "bn" ? "লাইট মোড" : "Light Mode"
        : state.lang === "bn" ? "ডার্ক মোড" : "Dark Mode";
    localStorage.setItem("ft_theme", state.theme);
  }

  function applyLanguage() {
    localStorage.setItem("ft_admin_lang", state.lang);
    const bn = state.lang === "bn";
    $("admin-brand-title").textContent = bn ? "First Takbir 40 Days — অ্যাডমিন ও স্কলার প্যানেল" : "First Takbir 40 Days — Admin & Scholar Panel";
    $("admin-brand-sub").textContent = bn
      ? "ব্যাচ ব্যবস্থাপনা, শিক্ষার্থী চেকলিস্ট, পিডিএফ ও কুইজ কন্ট্রোল"
      : "Batch Management, Student Checklists, PDFs & Quizzes";
    $("student-app-link").textContent = bn ? "শিক্ষার্থী পোর্টাল" : "Student Portal";
    $("admin-logout-btn").textContent = bn ? "লগআউট" : "Logout";
    $("atab-overview").textContent = bn ? "ড্যাশবোর্ড ও ব্যাচসমূহ" : "Dashboard & Batches";
    $("atab-students").textContent = bn ? "শিক্ষার্থী ও চেকলিস্ট" : "Students & Checklists";
    $("atab-resources").textContent = bn ? "পিডিএফ, হাদিস ও কুইজ" : "PDFs, Hadith & Quizzes";
    $("atab-qa").textContent = bn ? "প্রশ্নোত্তর (স্কলার) ও নোটিশ" : "Q&A (Scholar) & Notices";
    applyTheme();
    if (state.token) renderAll();
  }

  function renderOverview() {
    const s = state.summary || {};
    const bn = state.lang === "bn";
    const cards = [
      { label: bn ? "মোট ব্যাচ" : "Total Batches", val: s.total_batches || 0 },
      { label: bn ? "মোট শিক্ষার্থী" : "Total Students", val: s.total_students || 0 },
      { label: bn ? "মোট তাকবীরে উলা" : "Total First Takbirs", val: s.total_takbir_logs || 0 },
      { label: bn ? "অমীমাংসিত প্রশ্ন" : "Pending Q&A", val: s.unanswered_qa || 0 },
    ];
    $("summary-cards").innerHTML = cards
      .map(
        (c) => `
      <div class="card card-sm stack-sm">
        <span class="brand-subtitle">${c.label}</span>
        <strong style="font-size:1.6rem;">${c.val}</strong>
      </div>`
      )
      .join("");

    $("batches-grid").innerHTML = state.batches
      .map(
        (b) => `
      <div class="card card-sm" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <div>
          <strong>${escapeHtml(b.name)}</strong>
          <div class="brand-subtitle">${escapeHtml(b.description || "")}</div>
        </div>
        <div style="display:flex; gap:8px; align-items:center;">
          <span class="pill success">${b.student_count} ${bn ? "জন শিক্ষার্থী" : "Students"}</span>
          <button type="button" class="btn btn-sm view-batch-students-btn" data-batch-id="${b.id}">
            ${bn ? "চেকলিস্ট দেখুন" : "View Students"}
          </button>
        </div>
      </div>`
      )
      .join("");

    $("batches-grid").querySelectorAll(".view-batch-students-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        $("filter-batch").value = btn.dataset.batchId;
        switchTab("students");
        await loadStudents();
      });
    });

    // Populate batch dropdowns
    const optsAll = `<option value="all">${bn ? "সব ব্যাচ" : "All Batches"}</option>` +
      state.batches.map((b) => `<option value="${b.id}">${escapeHtml(b.name)} (${b.student_count})</option>`).join("");
    const curFilter = $("filter-batch").value || "all";
    $("filter-batch").innerHTML = optsAll;
    $("filter-batch").value = curFilter;
    $("res-batch").innerHTML = optsAll;
    $("notice-batch").innerHTML = optsAll;

    // Teacher Mentor Lists
    $("attention-list").innerHTML = state.needsAttention.length
      ? state.needsAttention
          .map(
            (st) => `
          <div class="card card-sm" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <div>
              <strong>${escapeHtml(st.name)} (Roll: ${escapeHtml(st.roll)})</strong>
              <div class="brand-subtitle">${escapeHtml(st.batch_name)} • Takbir: ${st.takbir_count}</div>
            </div>
            <button type="button" class="btn btn-sm btn-primary jump-inspect-btn" data-sid="${st.id}">${bn ? "খোঁজ নিন / দেখুন" : "Inspect"}</button>
          </div>`
          )
          .join("")
      : `<p class="brand-subtitle">${bn ? "সব শিক্ষার্থী সক্রিয় আছে মাশাআল্লাহ!" : "All students are active!"}</p>`;

    $("recent-reasons-list").innerHTML = state.recentReasons.length
      ? state.recentReasons
          .map(
            (r) => `
          <div class="card card-sm stack-sm">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
              <strong>${escapeHtml(r.student_name)} (Roll: ${escapeHtml(r.student_roll)})</strong>
              <span class="pill gold">Day ${r.day_number} • ${escapeHtml(r.waqt)}</span>
            </div>
            <p style="margin:0; color:var(--text-secondary);">${escapeHtml(r.description)}</p>
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <small class="brand-subtitle">${bn ? "জমার সময়" : "Submitted"}: ${escapeHtml(r.updated_at)}</small>
              <button type="button" class="btn btn-sm jump-inspect-btn" data-sid="${r.user_id}">${bn ? "দেখুন" : "Open"}</button>
            </div>
          </div>`
          )
          .join("")
      : `<p class="brand-subtitle">${bn ? "এখনো কোনো কারণ নোট পাওয়া যায়নি।" : "No reason notes logged yet."}</p>`;

    document.querySelectorAll(".jump-inspect-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchTab("students");
        inspectStudent(Number(btn.dataset.sid));
      });
    });
  }

  function renderStudentsTable() {
    const bn = state.lang === "bn";
    $("students-tbody").innerHTML = state.students
      .map(
        (st) => `
      <tr>
        <td><strong>${escapeHtml(st.name)}</strong></td>
        <td>${escapeHtml(st.roll)}</td>
        <td>${escapeHtml(st.batch_name)}</td>
        <td>${escapeHtml(st.contact)}</td>
        <td><span class="pill success">${st.takbir_count} / 200</span></td>
        <td>${st.days_logged} / 40</td>
        <td>${st.checklist_done}</td>
        <td>${st.quizzes_taken}</td>
        <td>
          <select class="select role-select" data-uid="${st.id}" style="min-height:34px; padding:4px 8px; width:auto;">
            <option value="student" ${st.role === "student" ? "selected" : ""}>Student</option>
            <option value="scholar" ${st.role === "scholar" ? "selected" : ""}>Scholar</option>
            <option value="admin" ${st.role === "admin" ? "selected" : ""}>Admin</option>
          </select>
        </td>
        <td>${st.role === "student" ? `<button type="button" class="btn btn-sm btn-primary inspect-student-btn" data-sid="${st.id}">${bn ? "চেকলিস্ট দেখুন" : "Inspect"}</button>` : "—"}</td>
      </tr>`
      )
      .join("");

    $("students-tbody").querySelectorAll(".role-select").forEach((sel) => {
      sel.addEventListener("change", async () => {
        try {
          await api(`/api/admin/users/${sel.dataset.uid}/role`, {
            method: "POST",
            body: { role: sel.value },
          });
          showToast("রোল আপডেট হয়েছে");
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    $("students-tbody").querySelectorAll(".inspect-student-btn").forEach((btn) => {
      btn.addEventListener("click", () => inspectStudent(Number(btn.dataset.sid)));
    });
  }

  async function inspectStudent(sid) {
    try {
      const data = await api(`/api/admin/students/${sid}`);
      state.selectedStudentDetail = data;
      renderStudentInspector();
      $("student-inspector").classList.remove("hidden");
      $("student-inspector").scrollIntoView({ behavior: "smooth" });
    } catch (e) {
      showToast(e.message);
    }
  }

  function renderStudentInspector() {
    const data = state.selectedStudentDetail;
    if (!data) return;
    const { student, stats, prayers, checklist, quiz_attempts } = data;
    $("inspector-title").textContent = `${student.name} — ${student.batch_name} (Roll: ${student.roll})`;
    $("inspector-meta").innerHTML = `
      <span class="pill success">Takbir-e-Ula: ${stats.total_takbir}/200</span>
      <span class="pill gold">Streak: ${stats.streak} Days</span>
      <span class="pill">Contact: ${escapeHtml(student.contact)}</span>
      <span class="pill">Quizzes Taken: ${quiz_attempts.length}</span>
    `;

    $("inspector-prayers").innerHTML = prayers.length
      ? `<table><thead><tr><th>Day</th><th>Waqt</th><th>Status</th><th>Time</th><th>Reason / নোট</th><th>Submitted At (সময়)</th><th>Edit</th></tr></thead>
         <tbody>${prayers
           .map(
             (p) => `<tr>
               <td>${p.day_number}</td>
               <td>${escapeHtml(p.waqt)}</td>
               <td>${p.got_first_takbir ? "Takbir-e-Ula" : escapeHtml(p.prayed_status)}</td>
               <td>${escapeHtml(p.prayed_time || "—")}</td>
               <td>${escapeHtml(p.description || "—")}</td>
               <td><small>${escapeHtml(p.updated_at || "—")}</small></td>
               <td><button type="button" class="btn btn-sm fill-prayer-edit-btn" data-day="${p.day_number}" data-waqt="${escapeHtml(p.waqt)}" data-status="${escapeHtml(p.prayed_status)}" data-time="${escapeHtml(p.prayed_time || "")}" data-desc="${escapeHtml(p.description || "")}">Edit</button></td>
             </tr>`
           )
           .join("")}</tbody></table>`
      : `<p class="brand-subtitle">এখনো কোনো সালাত রেকর্ড করা হয়নি।</p>`;

    $("inspector-prayers").querySelectorAll(".fill-prayer-edit-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("adm-p-day").value = btn.dataset.day;
        $("adm-p-waqt").value = btn.dataset.waqt;
        $("adm-p-status").value = btn.dataset.status;
        $("adm-p-time").value = btn.dataset.time;
        $("adm-p-desc").value = btn.dataset.desc;
      });
    });

    const mFilter = $("inspector-month-filter").value;
    const filteredCl = mFilter === "all" ? checklist : checklist.filter((c) => String(c.month_number) === mFilter);
    $("inspector-checklist").innerHTML = filteredCl.length
      ? `<table><thead><tr><th>M/D</th><th>আমল / Deed</th><th>Status</th><th>Count</th><th>Reason / নোট</th><th>Submitted At</th></tr></thead>
         <tbody>${filteredCl
           .map(
             (c) => `<tr>
               <td>M${c.month_number}-D${c.day_of_month}</td>
               <td>${escapeHtml(state.lang === "bn" ? c.title_bn : c.title_en)}</td>
               <td>${c.completed ? "✓ Done" : "Pending"}</td>
               <td>${c.count_value}</td>
               <td>${escapeHtml(c.description || "—")}</td>
               <td><small>${escapeHtml(c.updated_at || "—")}</small></td>
             </tr>`
           )
           .join("")}</tbody></table>`
      : `<p class="brand-subtitle">এখনো কোনো দৈনিক আমল রেকর্ড করা হয়নি।</p>`;
  }

  function renderResourcesAndQuizzes() {
    $("quiz-resource-sel").innerHTML = state.resources
      .map((r) => `<option value="${r.id}">${escapeHtml(r.title_bn)} (${r.resource_type})</option>`)
      .join("");

    $("admin-resources-list").innerHTML = state.resources
      .map(
        (r) => `
      <div class="card card-sm stack-sm">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong>${escapeHtml(r.title_bn)}</strong>
          <span class="pill gold">${r.question_count || 0} Qs</span>
        </div>
        <div class="brand-subtitle">${escapeHtml(r.batch_name || "All Batches")} • ${escapeHtml(r.created_at)}</div>
        ${r.file_name ? `<a class="btn btn-sm" href="${API_BASE}/api/resources/${r.id}/download?token=${encodeURIComponent(state.token)}" target="_blank">PDF খুলুন</a>` : ""}
      </div>`
      )
      .join("");

    $("admin-quiz-attempts").innerHTML = state.quizAttempts.length
      ? `<table><thead><tr><th>Student</th><th>Batch</th><th>Quiz</th><th>Score</th><th>Date</th></tr></thead>
         <tbody>${state.quizAttempts
           .map(
             (a) => `<tr>
               <td>${escapeHtml(a.student_name)} (${escapeHtml(a.student_roll)})</td>
               <td>${escapeHtml(a.batch_name)}</td>
               <td>${escapeHtml(a.title_bn)}</td>
               <td><span class="pill success">${a.score} / ${a.total_questions}</span></td>
               <td>${escapeHtml(a.created_at)}</td>
             </tr>`
           )
           .join("")}</tbody></table>`
      : `<p class="brand-subtitle">এখনো কেউ কুইজ দেয়নি।</p>`;
  }

  function renderQA() {
    $("admin-qa-list").innerHTML = state.qa
      .map(
        (q) => `
      <article class="card card-sm stack-sm">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong>${escapeHtml(q.title)}</strong>
          ${q.scholar_verified ? `<span class="pill success">✓ Scholar Verified</span>` : `<span class="pill warn">Needs Review</span>`}
        </div>
        <p style="margin:0;">${escapeHtml(q.question_text)}</p>
        <small class="brand-subtitle">${escapeHtml(q.student_name)} (Roll: ${escapeHtml(q.student_roll)}) • ${escapeHtml(q.batch_name)}</small>
        <form class="qa-answer-form stack-sm" data-qid="${q.id}">
          <textarea class="textarea qa-ans-input" required placeholder="উত্তর লিখুন...">${escapeHtml(q.answer_text || "")}</textarea>
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
              <input type="checkbox" class="qa-scholar-chk" ${q.scholar_verified ? "checked" : ""} />
              <span>Scholar Verified (স্কলার যাচাইকৃত)</span>
            </label>
            <div style="display:flex; gap:8px;">
              <button type="button" class="btn btn-sm qa-delete-btn" data-qid="${q.id}">মুছুন</button>
              <button type="submit" class="btn btn-sm btn-primary">উত্তর সেভ করুন</button>
            </div>
          </div>
        </form>
      </article>`
      )
      .join("");

    $("admin-qa-list").querySelectorAll(".qa-delete-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/admin/qa/${btn.dataset.qid}/delete`, { method: "POST", body: {} });
          showToast("প্রশ্ন মুছে ফেলা হয়েছে");
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    $("admin-qa-list").querySelectorAll(".qa-answer-form").forEach((form) => {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const qid = Number(form.dataset.qid);
        try {
          await api(`/api/admin/qa/${qid}/answer`, {
            method: "POST",
            body: {
              answer_text: form.querySelector(".qa-ans-input").value.trim(),
              scholar_verified: form.querySelector(".qa-scholar-chk").checked,
            },
          });
          showToast("উত্তর সংরক্ষিত হয়েছে");
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  function renderAll() {
    renderOverview();
    renderStudentsTable();
    renderResourcesAndQuizzes();
    renderQA();
  }

  async function loadStudents() {
    const bid = $("filter-batch").value || "all";
    const search = $("search-student").value.trim();
    const res = await api(`/api/admin/students?batch_id=${encodeURIComponent(bid)}&search=${encodeURIComponent(search)}`);
    state.students = res.students || [];
    renderStudentsTable();
  }

  async function loadAdminData() {
    const [ov, st, res, qa, att] = await Promise.all([
      api("/api/admin/overview"),
      api("/api/admin/students"),
      api("/api/resources"),
      api("/api/qa"),
      api("/api/admin/quiz-attempts"),
    ]);
    state.batches = ov.batches || [];
    state.summary = ov.summary || {};
    state.recentReasons = ov.recent_reasons || [];
    state.needsAttention = ov.needs_attention || [];
    state.students = st.students || [];
    state.resources = res.resources || [];
    state.qa = qa.questions || [];
    state.quizAttempts = att.attempts || [];

    $("admin-login-view").classList.add("hidden");
    $("admin-app-view").classList.remove("hidden");
    $("admin-logout-btn").classList.remove("hidden");
    $("admin-live-pill").classList.remove("hidden");
    renderAll();
  }

  function switchTab(tabName) {
    ["overview", "students", "resources", "qa"].forEach((name) => {
      $(`apanel-${name}`).classList.toggle("hidden", name !== tabName);
      document.querySelectorAll(`[data-atab="${name}"]`).forEach((b) => b.classList.toggle("active", name === tabName));
    });
  }

  function bindEvents() {
    $("lang-toggle").addEventListener("click", () => {
      state.lang = state.lang === "bn" ? "en" : "bn";
      applyLanguage();
    });
    $("theme-toggle").addEventListener("click", () => {
      state.theme = state.theme === "dark" ? "light" : "dark";
      applyTheme();
    });
    document.querySelectorAll("[data-atab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.atab));
    });

    $("admin-login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("admin-login-err").classList.add("hidden");
      try {
        const res = await api("/api/auth/login", {
          method: "POST",
          body: {
            contact: $("admin-contact").value.trim(),
            password: $("admin-password").value.trim(),
          },
        });
        if (!["admin", "scholar"].includes(res.user.role)) {
          throw new Error("শুধুমাত্র অ্যাডমিন বা স্কলার প্রবেশ করতে পারবেন।");
        }
        state.token = res.token;
        localStorage.setItem("ft_admin_token", state.token);
        await loadAdminData();
      } catch (err) {
        $("admin-login-err").textContent = err.message;
        $("admin-login-err").classList.remove("hidden");
      }
    });

    $("admin-logout-btn").addEventListener("click", () => {
      state.token = "";
      localStorage.removeItem("ft_admin_token");
      $("admin-login-view").classList.remove("hidden");
      $("admin-app-view").classList.add("hidden");
      $("admin-logout-btn").classList.add("hidden");
    });

    $("create-batch-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/admin/batches", {
          method: "POST",
          body: {
            name: $("new-batch-name").value.trim(),
            description: $("new-batch-desc").value.trim(),
          },
        });
        $("new-batch-name").value = "";
        $("new-batch-desc").value = "";
        showToast("নতুন ব্যাচ তৈরি হয়েছে");
        await loadAdminData();
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btn-db-backup").addEventListener("click", () => {
      window.open(`${API_BASE}/api/admin/backup?token=${encodeURIComponent(state.token)}`, "_blank");
    });

    $("btn-db-optimize").addEventListener("click", async () => {
      try {
        await api("/api/admin/optimize", { method: "POST", body: {} });
        showToast("ডেটাবেজ অপ্টিমাইজ সম্পন্ন হয়েছে");
      } catch (err) {
        showToast(err.message);
      }
    });

    $("filter-batch").addEventListener("change", loadStudents);
    $("search-student").addEventListener("input", loadStudents);
    $("export-batch-csv-btn").addEventListener("click", () => {
      const bid = $("filter-batch").value || "all";
      window.open(`${API_BASE}/api/admin/export/csv?batch_id=${encodeURIComponent(bid)}&token=${encodeURIComponent(state.token)}`, "_blank");
    });
    $("print-admin-btn").addEventListener("click", () => window.print());
    $("close-inspector-btn").addEventListener("click", () => $("student-inspector").classList.add("hidden"));
    $("inspector-month-filter").addEventListener("change", renderStudentInspector);

    $("send-feedback-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.selectedStudentDetail) return;
      try {
        await api("/api/admin/feedback", {
          method: "POST",
          body: {
            student_id: state.selectedStudentDetail.student.id,
            message: $("fb-message").value.trim(),
          },
        });
        $("fb-message").value = "";
        showToast("ফিডব্যাক পাঠানো হয়েছে");
      } catch (err) {
        showToast(err.message);
      }
    });

    $("admin-edit-prayer-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.selectedStudentDetail) return;
      const sid = state.selectedStudentDetail.student.id;
      const status = $("adm-p-status").value;
      try {
        await api(`/api/admin/students/${sid}/prayer`, {
          method: "POST",
          body: {
            day_number: Number($("adm-p-day").value),
            waqt: $("adm-p-waqt").value,
            prayed_status: status,
            got_first_takbir: status === "jamaah_takbir" ? 1 : 0,
            prayed_time: $("adm-p-time").value,
            description: $("adm-p-desc").value.trim(),
          },
        });
        showToast("সালাত সংশোধিত ও সংরক্ষিত হয়েছে");
        await inspectStudent(sid);
        await loadStudents();
      } catch (err) {
        showToast(err.message);
      }
    });

    $("resource-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData();
      fd.append("title_bn", $("res-title-bn").value.trim());
      fd.append("title_en", $("res-title-en").value.trim());
      fd.append("resource_type", $("res-type").value);
      fd.append("batch_id", $("res-batch").value);
      fd.append("content_text", $("res-content").value.trim());
      if ($("res-file").files[0]) {
        fd.append("file", $("res-file").files[0]);
      }
      try {
        await api("/api/admin/resources", { method: "POST", body: fd });
        $("resource-form").reset();
        showToast("পিডিএফ/হাদিস প্রকাশিত হয়েছে");
        await loadAdminData();
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btn-gen-30").addEventListener("click", () => {
      const lines = [];
      for (let i = 1; i <= 30; i++) {
        lines.push(`প্রশ্ন ${i}: ইসলামিক আমল ও তাকবীরে উলা যাচাই প্রশ্ন ${i} | অপশন ক | অপশন খ | অপশন গ | অপশন ঘ | 1 | সহীহ উত্তর হলো অপশন ক।`);
      }
      $("quiz-bulk-text").value = lines.join("\n");
    });

    $("quiz-create-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const rawLines = $("quiz-bulk-text").value
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      const questions = rawLines
        .map((line) => {
          const parts = line.split("|").map((p) => p.trim());
          if (parts.length < 6) return null;
          const correctIdx = Math.max(0, Math.min(3, Number(parts[5]) - 1));
          return {
            question_bn: parts[0],
            question_en: parts[0],
            options: [parts[1], parts[2], parts[3], parts[4]],
            correct_index: correctIdx,
            explanation_bn: parts[6] || "",
            explanation_en: parts[6] || "",
          };
        })
        .filter(Boolean);
      if (!questions.length) {
        showToast("সঠিক ফরম্যাটে অন্তত ১টি প্রশ্ন লিখুন");
        return;
      }
      try {
        const res = await api("/api/admin/quizzes", {
          method: "POST",
          body: {
            resource_id: Number($("quiz-resource-sel").value),
            title_bn: $("quiz-title-bn").value.trim(),
            title_en: $("quiz-title-bn").value.trim(),
            questions,
          },
        });
        $("quiz-bulk-text").value = "";
        showToast(`${res.added_questions}টি প্রশ্ন যুক্ত হয়েছে`);
        await loadAdminData();
      } catch (err) {
        showToast(err.message);
      }
    });

    $("notice-template").addEventListener("change", () => {
      const templates = {
        takbir: {
          title: "জামাত ও তাকবীরে উলা রিমাইন্ডার",
          body: "আসসালামু আলাইকুম প্রিয় শিক্ষার্থীবৃন্দ, আজ থেকেই প্রতিটি সালাতের ৫-১০ মিনিট পূর্বে মসজিদে উপস্থিত হয়ে তাকবীরে উলার সাথে জামাত আদায় নিশ্চিত করুন।",
        },
        fasting: {
          title: "সোম ও বৃহস্পতিবারের সুন্নত সিয়াম স্মারক",
          body: "আগামীকাল সুন্নত রোজার দিন! সাহরি খেয়ে রোজা রাখার নিয়ত করুন এবং চেকলিস্টে রেকর্ড করুন।",
        },
        quiz: {
          title: "নতুন ক্লাস পিডিএফ ও কুইজ প্রকাশিত হয়েছে",
          body: "লাইব্রেরি সেকশনে নতুন ক্লাস পিডিএফ ও মূল্যায়ন কুইজ যোগ করা হয়েছে। পড়ে কুইজে অংশ নিয়ে নিজেকে যাচাই করুন।",
        },
      };
      const t = templates[$("notice-template").value];
      if (t) {
        $("notice-title").value = t.title;
        $("notice-body").value = t.body;
      }
    });

    $("notice-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/admin/notices", {
          method: "POST",
          body: {
            batch_id: $("notice-batch").value,
            title_bn: $("notice-title").value.trim(),
            body_bn: $("notice-body").value.trim(),
          },
        });
        $("notice-form").reset();
        showToast("নোটিশ পাঠানো হয়েছে");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  async function init() {
    bindEvents();
    applyLanguage();
    if (state.token) {
      try {
        await loadAdminData();
      } catch (e) {
        localStorage.removeItem("ft_admin_token");
        state.token = "";
      }
    }
    setInterval(() => {
      if (state.token && document.visibilityState === "visible") {
        loadAdminData().catch(() => {});
      }
    }, 10000);
  }

  init();
})();
