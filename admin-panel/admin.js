(function () {
  "use strict";

  const API_BASE =
    window.location.protocol === "file:"
      ? "http://localhost:8000"
      : "";

  const state = {
    lang: localStorage.getItem("ft_admin_lang") || "bn",
    theme: localStorage.getItem("ft_theme") || "light",
    token: localStorage.getItem("ft_admin_token") || "",
    user: null,
    pendingAvatarUrl: undefined,
    batches: [],
    summary: {},
    recentReasons: [],
    needsAttention: [],
    students: [],
    checklistItems: [],
    selectedStudentDetail: null,
    resources: [],
    quizAttempts: [],
    qa: [],
    notices: [],
    attendanceData: { date: "", sessions: [], attendance: [] },
    batchSummaryData: null,
  };

  function todayLocalStr() {
    const dt = new Date(Date.now() + 6 * 3600 * 1000);
    return dt.toISOString().slice(0, 10);
  }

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

  function bnToEnDigits(str) {
    const map = { "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4", "৫": "5", "৬": "6", "৭": "7", "৮": "8", "৯": "9" };
    return String(str || "").replace(/[০-৯]/g, (d) => map[d] || d);
  }

  function renderAvatarBox(el, avatarUrl, userName) {
    if (!el) return;
    if (avatarUrl) {
      el.innerHTML = `<img src="${escapeHtml(avatarUrl)}" alt="Avatar" style="width:100%; height:100%; object-fit:cover; display:block;" />`;
    } else {
      el.textContent = (String(userName || "A").trim().charAt(0).toUpperCase()) || "A";
    }
  }

  function renderAdminProfileUI() {
    if (!state.user) return;
    const activeAvatar = state.pendingAvatarUrl !== undefined ? state.pendingAvatarUrl : (state.user.avatar_url || "");
    renderAvatarBox($("adm-topbar-avatar"), state.user.avatar_url || "", state.user.name);
    if ($("adm-profile-label")) {
      $("adm-profile-label").textContent = String(state.user.name || "").split(/\s+/)[0] || (state.lang === "bn" ? "প্রোফাইল" : "Profile");
    }
    renderAvatarBox($("adm-prof-preview-circle"), activeAvatar, state.user.name);
    if ($("adm-prof-name") && document.activeElement !== $("adm-prof-name")) {
      $("adm-prof-name").value = state.user.name || "";
    }
    if ($("adm-prof-roll") && document.activeElement !== $("adm-prof-roll")) {
      $("adm-prof-roll").value = state.user.roll || "";
    }
  }

  function resizeAdminImageFileToDataUrl(file, maxDim = 160) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Could not read image"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Invalid image file"));
        img.onload = () => {
          const canvas = document.createElement("canvas");
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", 0.82));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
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
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, Object.assign({}, options, { headers }));
    } catch (netErr) {
      const err = new Error(netErr && netErr.message ? netErr.message : "Network error");
      err.status = 0;
      err.isNetworkError = true;
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (state.lang === "bn" ? data.error_bn || data.error : data.error) || "Request failed";
      const err = new Error(msg);
      err.status = res.status;
      err.isNetworkError = false;
      throw err;
    }
    return data;
  }

  async function downloadAuthenticatedFile(path, fallbackFilename) {
    try {
      const res = await fetch(`${API_BASE}${path}`, {
        headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error((state.lang === "bn" ? data.error_bn || data.error : data.error) || "Download failed");
      }
      const disp = res.headers.get("Content-Disposition") || "";
      const match = disp.match(/filename="([^"]+)"/i);
      const fname = (match && match[1]) || fallbackFilename;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      showToast(err.message);
    }
  }

  const ADM_ICONS = {
    lock: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    unlock: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`,
    folder: `<svg class="inline-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
    slides: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
    file: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
    trash: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`,
    book: `<svg class="inline-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`,
    pin: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>`,
    device: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
    wifi: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`,
    close: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
    check: `<svg class="inline-svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`,
    layers: `<svg class="inline-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
    users: `<svg class="inline-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    flame: `<svg class="inline-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>`,
    help: `<svg class="inline-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
    eye: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`,
    eyeOff: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`,
  };

  function setAdmTabText(id, label) {
    const el = $(id);
    if (!el) return;
    const span = el.querySelector(".tab-label");
    if (span) span.textContent = label;
    else el.textContent = label;
  }

  function closeAdmMobileMenu() {
    const actions = $("adm-topbar-actions");
    const menuBtn = $("adm-mobile-menu-btn");
    if (actions) actions.classList.remove("menu-open");
    if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
  }

  function applyTheme(animateSnap = false) {
    if (animateSnap) document.documentElement.classList.add("theme-switching");
    document.documentElement.setAttribute("data-theme", state.theme);
    const isDark = state.theme === "dark";
    $("theme-toggle").textContent = isDark
      ? state.lang === "bn" ? "লাইট মোড" : "Light Mode"
      : state.lang === "bn" ? "ডার্ক মোড" : "Dark Mode";
    const tc = $("adm-theme-color-meta");
    if (tc) tc.setAttribute("content", isDark ? "#0d1412" : "#0f6b4e");
    const mBtn = $("adm-mobile-theme-btn");
    if (mBtn) {
      mBtn.setAttribute("aria-pressed", String(isDark));
      mBtn.innerHTML = isDark
        ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`
        : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
    }
    localStorage.setItem("ft_theme", state.theme);
    if (animateSnap) {
      requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove("theme-switching")));
    }
  }

  function applyLanguage() {
    localStorage.setItem("ft_admin_lang", state.lang);
    const bn = state.lang === "bn";
    document.documentElement.lang = state.lang;

    if ($("lang-toggle")) {
      $("lang-toggle").textContent = bn ? "বাংলা ✓ | English" : "English ✓ | বাংলা";
    }
    if ($("lbl-adm-sec-badge")) $("lbl-adm-sec-badge").textContent = bn ? "সুরক্ষিত ও যাচাইকৃত" : "Protected Access";
    if ($("adm-institute-name")) $("adm-institute-name").textContent = bn ? "আস-সুন্নাহ স্কিল ডেভেলপমেন্ট ইনস্টিটিউট" : "As-Sunnah Skill Development Institute";
    if ($("adm-institute-tagline")) $("adm-institute-tagline").textContent = bn ? "নিয়মিত মুহাসাবা করি, উন্নতি অব্যাহত রাখি" : "Consistent Muhasaba, Continuous Growth";

    $("admin-brand-title").textContent = bn ? "Daily Muhasaba — অ্যাডমিন ও স্কলার প্যানেল" : "Daily Muhasaba — Admin & Scholar Panel";
    if ($("lbl-adm-share-title")) $("lbl-adm-share-title").textContent = bn ? "শিক্ষার্থী পোর্টাল শেয়ার ও QR কোড" : "Share Student Portal & QR Code";
    if ($("btn-adm-copy-portal")) $("btn-adm-copy-portal").textContent = bn ? "লিংক কপি" : "Copy Link";
    if ($("btn-adm-copy-wa")) $("btn-adm-copy-wa").textContent = bn ? "WhatsApp আমন্ত্রণ কপি" : "Copy WhatsApp Invite";
    if ($("btn-adm-toggle-qr")) $("btn-adm-toggle-qr").textContent = bn ? "QR কোড" : "QR Code";
    if ($("adm-portal-open-link")) $("adm-portal-open-link").textContent = bn ? "খুলুন" : "Open";
    if ($("lbl-adm-qr-caption")) $("lbl-adm-qr-caption").textContent = bn ? "স্ক্যান করেই শিক্ষার্থীরা ঢুকতে পারবেন" : "Students can scan to open Daily Muhasaba";
    if ($("btn-adm-approve-all")) $("btn-adm-approve-all").textContent = bn ? "সবাইকে অনুমোদন দিন" : "Approve All";
    $("admin-brand-sub").textContent = bn
      ? "ব্যাচ ব্যবস্থাপনা, শিক্ষার্থী চেকলিস্ট, পিডিএফ ও কুইজ কন্ট্রোল"
      : "Batch Management, Student Checklists, PDFs & Quizzes";
    $("admin-live-pill").textContent = bn ? "লাইভ সিঙ্ক (১০ সেঃ)" : "Live Sync (10s)";
    $("student-app-link").textContent = bn ? "শিক্ষার্থী পোর্টাল" : "Student Portal";
    $("admin-logout-btn").textContent = bn ? "লগআউট" : "Logout";

    $("lbl-admin-login").textContent = bn ? "অ্যাডমিন / স্কলার লগইন" : "Admin / Scholar Login";
    $("lbl-admin-contact").textContent = bn ? "অ্যাডমিন জিমেইল / মোবাইল" : "Admin Gmail / Mobile";
    $("lbl-admin-pass").textContent = bn ? "পাসওয়ার্ড" : "Password";
    $("btn-admin-signin").textContent = bn ? "অ্যাডমিন প্যানেলে প্রবেশ করুন" : "Sign In to Admin Panel";
    if ($("lbl-adm-reg-note")) {
      $("lbl-adm-reg-note").textContent = bn
        ? "নিরাপত্তার কারণে অ্যাডমিন প্যানেলে সরাসরি পাবলিক রেজিস্ট্রেশন নেই। লগইন করার পর ড্যাশবোর্ড থেকে একাধিক নতুন অ্যাডমিন বা স্কলার যুক্ত করা যাবে।"
        : "For security, public self-registration is disabled for admins. Sign in to add more Admins or Scholars from the Dashboard.";
    }
    if ($("adm-show-forgot-btn")) $("adm-show-forgot-btn").textContent = bn ? "পাসওয়ার্ড ভুলে গেছেন?" : "Forgot Password?";
    if ($("lbl-adm-forgot-title")) $("lbl-adm-forgot-title").textContent = bn ? "অ্যাডমিন পাসওয়ার্ড রিসেট (OTP)" : "Admin Password Reset (OTP)";
    if ($("lbl-adm-forgot-contact")) $("lbl-adm-forgot-contact").textContent = bn ? "অ্যাডমিন জিমেইল বা মোবাইল" : "Admin Gmail or Mobile";
    if ($("adm-send-forgot-otp-btn")) $("adm-send-forgot-otp-btn").textContent = bn ? "কোড পাঠান" : "Send OTP";
    if ($("adm-fill-forgot-otp-btn")) $("adm-fill-forgot-otp-btn").textContent = bn ? "কোড বসান" : "Use OTP";
    if ($("lbl-adm-forgot-otp")) $("lbl-adm-forgot-otp").textContent = bn ? "৬-সংখ্যার রিসেট OTP" : "6-Digit Reset OTP";
    if ($("lbl-adm-forgot-pw")) $("lbl-adm-forgot-pw").textContent = bn ? "নতুন পাসওয়ার্ড (কমপক্ষে ৪ অক্ষর)" : "New Password (min 4 chars)";
    if ($("btn-adm-forgot-submit")) $("btn-adm-forgot-submit").textContent = bn ? "পাসওয়ার্ড আপডেট করুন" : "Update Password";
    if ($("adm-back-login-btn")) $("adm-back-login-btn").textContent = bn ? "লগইনে ফিরুন" : "Back to Login";
    if ($("adm-profile-modal-title")) $("adm-profile-modal-title").textContent = bn ? "অ্যাডমিন / স্কলার প্রোফাইল ও পাসওয়ার্ড" : "Admin / Scholar Profile & Password";
    if ($("lbl-adm-prof-photo")) $("lbl-adm-prof-photo").textContent = bn ? "প্রোফাইল ছবি" : "Profile Photo";
    if ($("adm-prof-remove-photo-btn")) $("adm-prof-remove-photo-btn").textContent = bn ? "ছবি সরান" : "Remove Photo";
    if ($("lbl-adm-prof-name")) $("lbl-adm-prof-name").textContent = bn ? "নাম" : "Name";
    if ($("lbl-adm-prof-roll")) $("lbl-adm-prof-roll").textContent = bn ? "অ্যাডমিন আইডি" : "Admin ID";
    if ($("btn-adm-prof-save")) $("btn-adm-prof-save").textContent = bn ? "প্রোফাইল সংরক্ষণ" : "Save Profile";
    if ($("lbl-adm-prof-pw-h")) $("lbl-adm-prof-pw-h").textContent = bn ? "পাসওয়ার্ড পরিবর্তন" : "Change Password";
    if ($("lbl-adm-prof-cur-pw")) $("lbl-adm-prof-cur-pw").textContent = bn ? "বর্তমান পাসওয়ার্ড" : "Current Password";
    if ($("lbl-adm-prof-new-pw")) $("lbl-adm-prof-new-pw").textContent = bn ? "নতুন পাসওয়ার্ড (কমপক্ষে ৪ অক্ষর)" : "New Password (min 4 chars)";
    if ($("btn-adm-prof-pw-save")) $("btn-adm-prof-pw-save").textContent = bn ? "নতুন পাসওয়ার্ড সংরক্ষণ" : "Update Password";
    if ($("btn-adm-reset-data")) $("btn-adm-reset-data").textContent = bn ? "ডেটা রিসেট করুন" : "Reset Student Data";
    if ($("btn-adm-delete-student")) $("btn-adm-delete-student").textContent = bn ? "শিক্ষার্থী মুছুন" : "Delete Student";

    setAdmTabText("atab-overview", bn ? "ড্যাশবোর্ড ও ব্যাচসমূহ" : "Dashboard & Batches");
    setAdmTabText("atab-students", bn ? "শিক্ষার্থী ও চেকলিস্ট" : "Students & Checklists");
    setAdmTabText("atab-resources", bn ? "পিডিএফ, হাদিস ও কুইজ" : "PDFs, Hadith & Quizzes");
    setAdmTabText("atab-divisions", bn ? "জেনারেল ও আলেম" : "General & Alim");
    setAdmTabText("atab-qa", bn ? "প্রশ্নোত্তর (স্কলার) ও নোটিশ" : "Q&A (Scholar) & Notices");
    if ($("adm-footer-note")) $("adm-footer-note").textContent = bn ? "আস-সুন্নাহ স্কিল ডেভেলপমেন্ট ইনস্টিটিউট — Admin & Scholar Console" : "As-Sunnah Skill Development Institute — Admin & Scholar Console";
    if ($("adm-footer-student-link")) $("adm-footer-student-link").textContent = bn ? "শিক্ষার্থী পোর্টাল" : "Student Portal";

    $("lbl-batches-list").textContent = bn ? "ব্যাচ অনুযায়ী শিক্ষার্থী সংখ্যা" : "Students per Batch";
    $("lbl-create-batch").textContent = bn ? "নতুন ব্যাচ তৈরি করুন" : "Create New Batch";
    $("lbl-batch-name").textContent = bn ? "ব্যাচের নাম" : "Batch Name";
    $("lbl-batch-desc").textContent = bn ? "বিবরণ" : "Description";
    $("new-batch-name").placeholder = bn ? "Batch-04 (সাদিক)" : "Batch-04 (Sadiq)";
    $("new-batch-desc").placeholder = bn ? "আস-সুন্নাহ ৩ মাসের কোর্স" : "As-Sunnah 3-Month Course";
    $("btn-add-batch").textContent = bn ? "ব্যাচ যোগ করুন" : "Add Batch";
    $("btn-db-backup").textContent = bn ? "ডেটাবেজ ব্যাকআপ ডাউনলোড" : "Download DB Backup";
    $("btn-db-optimize").textContent = bn ? "ডেটাবেজ অপ্টিমাইজ" : "Optimize Database";
    $("lbl-attention").textContent = bn ? "উস্তাদের নজরদারি: যাদের খোঁজ নেওয়া দরকার" : "Mentor Attention: Students Needing Follow-Up";
    $("lbl-recent-reasons").textContent = bn ? "শিক্ষার্থীদের সাম্প্রতিক কারণ ও নোট (রিয়েল-টাইম)" : "Recent Student Reasons & Notes (Real-Time)";

    $("lbl-filter-batch").textContent = bn ? "ব্যাচ ফিল্টার" : "Filter Batch";
    $("lbl-search-student").textContent = bn ? "নাম, রোল বা নম্বর দিয়ে খুঁজুন" : "Search by Name, Roll or Contact";
    $("search-student").placeholder = bn ? "নাম / রোল..." : "Name / Roll...";
    $("export-batch-csv-btn").textContent = bn ? "CSV/Excel ডাউনলোড" : "Download CSV";
    $("print-admin-btn").textContent = bn ? "প্রিন্ট" : "Print";
    $("lbl-student-list").textContent = bn ? "শিক্ষার্থীদের তালিকা ও সারসংক্ষেপ" : "Students Directory & Summary";

    const thRow = $("students-table-head");
    if (thRow) {
      const headers = bn
        ? ["নাম", "রোল", "ব্যাচ", "যোগাযোগ", "তাকবীরে উলা (/২০০)", "সক্রিয় দিন", "দৈনিক আমল", "কুইজ", "ভূমিকা", "বিস্তারিত"]
        : ["Name", "Roll", "Batch", "Contact", "First Takbir (/200)", "Days Logged", "Daily Deeds", "Quizzes", "Role", "Details"];
      thRow.innerHTML = headers.map((h) => `<th>${h}</th>`).join("");
    }

    $("close-inspector-btn").innerHTML = `${ADM_ICONS.close} ${bn ? "বন্ধ করুন" : "Close"}`;
    $("lbl-send-fb").textContent = bn ? "শিক্ষার্থীকে ব্যক্তিগত পরামর্শ / ফিডব্যাক পাঠান" : "Send Personal Feedback to Student";
    $("fb-message").placeholder = bn ? "মাশাআল্লাহ! তাকবীরে উলায় আরও যত্নশীল হোন..." : "MashaAllah! Keep striving for First Takbir...";
    $("btn-send-fb").textContent = bn ? "পাঠান" : "Send";
    if ($("lbl-adm-reset-pw")) $("lbl-adm-reset-pw").textContent = bn ? "শিক্ষার্থীর পাসওয়ার্ড রিসেট (অ্যাডমিন)" : "Reset Student Password (Admin Only)";
    if ($("adm-reset-pw")) $("adm-reset-pw").placeholder = bn ? "নতুন পাসওয়ার্ড / পিন (কমপক্ষে ৪ অক্ষর)" : "New password / PIN (min 4 chars)";
    if ($("btn-adm-reset-pw")) $("btn-adm-reset-pw").textContent = bn ? "পাসওয়ার্ড রিসেট করুন" : "Reset Password";
    $("lbl-inspector-prayers-h").textContent = bn ? "৪০ দিনের First Takbir ও কারণসমূহ (শুধু অ্যাডমিন এডিট করতে পারবেন)" : "40-Day First Takbir & Reasons (Admin Override Only)";
    $("lbl-adm-override-h").textContent = bn ? "সালাত সংশোধন / আপডেট করুন (Admin Override)" : "Update / Override Prayer Entry (Admin Only)";
    $("lbl-adm-p-day").textContent = bn ? "দিন (১–৪০)" : "Day (1–40)";
    $("lbl-adm-p-waqt").textContent = bn ? "ওয়াক্ত" : "Waqt";
    $("lbl-adm-p-status").textContent = bn ? "অবস্থা" : "Status";
    if ($("adm-p-status")) {
      const curSt = $("adm-p-status").value || "jamaah_takbir";
      $("adm-p-status").innerHTML = bn
        ? `<option value="jamaah_takbir">তাকবীরে উলা</option><option value="jamaah_late">জামাত (দেরিতে)</option><option value="alone">একাকী পড়া</option><option value="qaza">ক্বাযা আদায়</option><option value="missed">পড়া হয়নি</option>`
        : `<option value="jamaah_takbir">Takbir-e-Ula</option><option value="jamaah_late">In Jama'ah (Late)</option><option value="alone">Prayed Alone</option><option value="qaza">Qaza</option><option value="missed">Missed</option>`;
      $("adm-p-status").value = curSt;
    }
    if ($("inspector-month-filter")) {
      const curM = $("inspector-month-filter").value || "1";
      $("inspector-month-filter").innerHTML = bn
        ? `<option value="1">মাস ১</option><option value="2">মাস ২</option><option value="3">মাস ৩</option><option value="4">মাস ৪</option><option value="all">সব মাস (ইতিহাস)</option>`
        : `<option value="1">Month 1</option><option value="2">Month 2</option><option value="3">Month 3</option><option value="4">Month 4</option><option value="all">All Months (History)</option>`;
      $("inspector-month-filter").value = curM;
    }
    if ($("cu-role")) {
      const curRole = $("cu-role").value || "admin";
      $("cu-role").innerHTML = bn
        ? `<option value="admin">Admin (পূর্ণ নিয়ন্ত্রণ)</option><option value="scholar">Scholar (স্কলার)</option><option value="student">Student (শিক্ষার্থী)</option>`
        : `<option value="admin">Admin (Full Control)</option><option value="scholar">Scholar (Scholar)</option><option value="student">Student (Student)</option>`;
      $("cu-role").value = curRole;
    }
    $("lbl-adm-p-time").textContent = bn ? "সময়" : "Time";
    $("lbl-adm-p-desc").textContent = bn ? "সংশোধন নোট / কারণ" : "Override Note / Reason";
    $("adm-p-desc").placeholder = bn ? "অ্যাডমিন কর্তৃক সংশোধিত..." : "Corrected by admin...";
    $("lbl-adm-p-dua").textContent = bn ? "সালাতের পরের দোয়া" : "Post-Salah Dua";
    $("lbl-adm-p-kalima").textContent = bn ? "তাসবিহ / কালেমা" : "Tasbih / Kalima";
    if ($("btn-adm-reset-device")) $("btn-adm-reset-device").innerHTML = `${ADM_ICONS.device} ${bn ? "ডিভাইস রিসেট" : "Reset Device"}`;
    if ($("lbl-att-policy-title")) $("lbl-att-policy-title").textContent = bn ? "ক্লাসরুম লোকেশন ও ডিভাইস নিয়ন্ত্রণ (বাইরে থেকে হাজিরা বন্ধ)" : "Classroom Location & Device Restrictions";
    if ($("lbl-att-policy-strict")) $("lbl-att-policy-strict").textContent = bn ? "সক্রিয় সেশন/পিন ছাড়া হাজিরা বন্ধ (Strict Mode)" : "Require active session/PIN (block outside check-ins)";
    if ($("lbl-att-policy-device")) $("lbl-att-policy-device").textContent = bn ? "ডিভাইস লক (১টি ডিভাইস = ১ জন শিক্ষার্থী)" : "Device Lock (1 device per student)";
    if ($("lbl-att-policy-lat")) $("lbl-att-policy-lat").textContent = bn ? "ক্লাসরুম Latitude (ঐচ্ছিক)" : "Classroom Latitude (optional)";
    if ($("lbl-att-policy-lng")) $("lbl-att-policy-lng").textContent = bn ? "ক্লাসরুম Longitude (ঐচ্ছিক)" : "Classroom Longitude (optional)";
    if ($("lbl-att-policy-radius")) $("lbl-att-policy-radius").textContent = bn ? "সীমানা / ব্যাসার্ধ (মিটার: ২০–৫০০০)" : "Geofence Radius (meters: 20–5000)";
    if ($("lbl-att-policy-ip")) $("lbl-att-policy-ip").textContent = bn ? "অনুমোদিত ক্লাসরুম ওয়াই-ফাই / IP (ঐচ্ছিক)" : "Allowed Classroom Wi-Fi / IP (optional)";
    if ($("btn-att-use-my-gps")) $("btn-att-use-my-gps").innerHTML = `${ADM_ICONS.pin} ${bn ? "বর্তমান লোকেশন নিন" : "Use Current GPS"}`;
    if ($("btn-att-clear-gps")) $("btn-att-clear-gps").innerHTML = `${ADM_ICONS.close} ${bn ? "লোকেশন মুছুন" : "Clear GPS"}`;
    if ($("btn-att-use-my-ip")) $("btn-att-use-my-ip").innerHTML = `${ADM_ICONS.wifi} ${bn ? "বর্তমান IP বসান" : "Use Current IP"}`;
    if ($("btn-save-att-policy")) $("btn-save-att-policy").textContent = bn ? "নিয়ন্ত্রণ সেভ করুন" : "Save Restrictions";
    if ($("btn-close-att-session")) $("btn-close-att-session").innerHTML = `${ADM_ICONS.lock} ${bn ? "সেশন বন্ধ করুন" : "Close Session"}`;
    if ($("adm-syl-unlock-all")) $("adm-syl-unlock-all").innerHTML = `${ADM_ICONS.unlock} ${bn ? "সব আনলক করুন" : "Unlock All"}`;
    if ($("adm-syl-lock-all")) $("adm-syl-lock-all").innerHTML = `${ADM_ICONS.lock} ${bn ? "সব লক করুন" : "Lock All"}`;
    const mobLabels = bn
      ? { overview: "ড্যাশবোর্ড", students: "শিক্ষার্থী", resources: "পিডিএফ", divisions: "বিভাগ", qa: "প্রশ্নোত্তর" }
      : { overview: "Dashboard", students: "Students", resources: "Resources", divisions: "Divisions", qa: "Q&A" };
    Object.entries(mobLabels).forEach(([key, label]) => {
      const mBtn = document.querySelector(`#adm-mobile-nav [data-atab="${key}"] span`);
      if (mBtn) mBtn.textContent = label;
    });
    if ($("lbl-att-duration")) $("lbl-att-duration").textContent = bn ? "পিনের মেয়াদ (সময়সীমা)" : "PIN Expiry";
    if ($("lbl-att-policy-hint")) $("lbl-att-policy-hint").textContent = bn ? "টিপস: শিক্ষার্থীরা ১০০–২০০ মিটার দূরে থাকলে GPS সীমানা ৩০–৫০ মিটার রাখুন এবং প্রতি ক্লাসে ১০ মিনিটের নতুন পিন দিন।" : "Tip: If dorms are 100–200m away, set GPS radius to 30–50m and use a 10-min rotating PIN.";
    $("btn-adm-save-prayer").textContent = bn ? "সালাত সংরক্ষণ / সংশোধন করুন" : "Save / Override Prayer";
    $("lbl-inspector-cl-h").textContent = bn ? "৪ মাসের দৈনিক আমল (২৫টি চেকলিস্ট)" : "4-Month Daily Deeds (All 25 Checklist)";
    $("lbl-inspector-extras-h").textContent = bn ? "দৈনিক রোজা, কুরআন ও জার্নাল" : "Daily Fasting, Qur'an & Journal";
    $("lbl-inspector-feedback-h").textContent = bn ? "প্রেরিত ফিডব্যাক / পরামর্শ" : "Sent Feedback";
    $("lbl-inspector-quizzes-h").textContent = bn ? "কুইজ ফলাফল" : "Quiz Scores";

    $("lbl-pub-resource").textContent = bn ? "ক্লাস পিডিএফ ও হাদিস আপলোড করুন" : "Upload Class PDF & Hadith";
    $("lbl-res-title-bn").textContent = bn ? "শিরোনাম (বাংলা)" : "Title (Bengali)";
    $("lbl-res-title-en").textContent = bn ? "শিরোনাম (ইংরেজি)" : "Title (English)";
    $("lbl-res-type").textContent = bn ? "ধরন" : "Type";
    $("lbl-res-batch").textContent = bn ? "টার্গেট ব্যাচ" : "Target Batch";
    $("lbl-res-file").textContent = bn ? "PDF ফাইল (ঐচ্ছিক)" : "PDF File (Optional)";
    $("lbl-res-content").textContent = bn ? "হাদিস বা ক্লাস নোটের বিস্তারিত" : "Hadith or Class Note Details";
    $("btn-pub-res").textContent = bn ? "প্রকাশ করুন (সব শিক্ষার্থী পাবে)" : "Publish Resource";

    $("lbl-add-quiz").textContent = bn ? "পিডিএফ-ভিত্তিক কুইজ যোগ করুন (৩০/৫০/১০০ প্রশ্ন)" : "Attach PDF Quiz (30/50/100 Questions)";
    $("lbl-quiz-resource").textContent = bn ? "কোন পিডিএফ/হাদিসের ওপর কুইজ?" : "Target Resource / PDF";
    $("lbl-quiz-title").textContent = bn ? "কুইজের শিরোনাম" : "Quiz Title";
    $("quiz-title-bn").placeholder = bn ? "পিডিএফ মূল্যায়ন কুইজ" : "PDF Assessment Quiz";
    $("lbl-quiz-bulk").textContent = bn
      ? "প্রশ্ন তালিকা (প্রতি লাইনে একটি: প্রশ্ন | অপশন১ | অপশন২ | অপশন৩ | অপশন৪ | সঠিক নম্বর ১-৪ | ব্যাখ্যা)"
      : "Questions (One per line: Question | Opt1 | Opt2 | Opt3 | Opt4 | Correct 1-4 | Explanation)";
    $("btn-gen-30").textContent = bn ? "৩০টি প্রশ্ন তৈরি" : "Generate 30 Qs";
    if ($("btn-gen-50")) $("btn-gen-50").textContent = bn ? "৫০টি প্রশ্ন তৈরি" : "Generate 50 Qs";
    if ($("btn-gen-100")) $("btn-gen-100").textContent = bn ? "১০০টি প্রশ্ন তৈরি" : "Generate 100 Qs";
    $("btn-save-quiz").textContent = bn ? "কুইজ সংরক্ষণ করুন" : "Save Quiz";
    $("lbl-published-res").textContent = bn ? "প্রকাশিত পিডিএফ/হাদিস ও কুইজ ফলাফল" : "Published Resources & Quiz Attempts";

    $("lbl-publish-notice").textContent = bn ? "ব্যাচ নোটিশ প্রকাশ করুন" : "Publish Batch Notice";
    $("lbl-notice-batch").textContent = bn ? "টার্গেট ব্যাচ" : "Target Batch";
    $("lbl-notice-template").textContent = bn ? "দ্রুত নোটিশ টেম্পলেট" : "Quick Notice Template";
    $("lbl-notice-title").textContent = bn ? "নোটিশের শিরোনাম" : "Notice Title";
    $("lbl-notice-body").textContent = bn ? "বিস্তারিত" : "Details";
    $("btn-send-notice").textContent = bn ? "নোটিশ পাঠান" : "Send Notice";
    if ($("lbl-published-notices")) $("lbl-published-notices").textContent = bn ? "প্রকাশিত নোটিশসমূহ" : "Published Notices";
    $("lbl-qa-panel").textContent = bn ? "উস্তাদ ও স্কলার প্রশ্নোত্তর প্যানেল" : "Ustad & Scholar Q&A Panel";

    if ($("lbl-adm-create-user")) $("lbl-adm-create-user").textContent = bn ? "নতুন অ্যাডমিন / স্কলার / শিক্ষার্থী যোগ করুন" : "Add New Admin / Scholar / Student";
    if ($("lbl-cu-name")) $("lbl-cu-name").textContent = bn ? "পূর্ণ নাম" : "Full Name";
    if ($("lbl-cu-contact")) $("lbl-cu-contact").textContent = bn ? "জিমেইল / মোবাইল নম্বর" : "Gmail / Mobile";
    if ($("lbl-cu-pw")) $("lbl-cu-pw").textContent = bn ? "পাসওয়ার্ড (কমপক্ষে ৪ অক্ষর)" : "Password (min 4 chars)";
    if ($("lbl-cu-role")) $("lbl-cu-role").textContent = bn ? "ভূমিকা (Role)" : "Role";
    if ($("lbl-cu-batch")) $("lbl-cu-batch").textContent = bn ? "ব্যাচ" : "Batch";
    if ($("lbl-cu-roll")) $("lbl-cu-roll").textContent = bn ? "আইডি / রোল" : "ID / Roll";
    if ($("btn-cu-submit")) $("btn-cu-submit").textContent = bn ? "নতুন অ্যাকাউন্ট তৈরি করুন" : "Create Account";

    applyTheme();
    if (state.token) renderAll();
  }

  function renderOverview() {
    const s = state.summary || {};
    const bn = state.lang === "bn";
    const cards = [
      { label: bn ? "মোট ব্যাচ" : "Total Batches", val: s.total_batches || 0, icon: ADM_ICONS.layers, tone: "" },
      { label: bn ? "মোট শিক্ষার্থী" : "Total Students", val: s.total_students || 0, icon: ADM_ICONS.users, tone: "" },
      { label: bn ? "মোট তাকবীরে উলা" : "Total First Takbirs", val: s.total_takbir_logs || 0, icon: ADM_ICONS.flame, tone: "gold" },
      { label: bn ? "অমীমাংসিত প্রশ্ন" : "Pending Q&A", val: s.unanswered_qa || 0, icon: ADM_ICONS.help, tone: (s.unanswered_qa || 0) > 0 ? "warn" : "" },
    ];
    $("summary-cards").innerHTML = cards
      .map(
        (c) => `
      <div class="card adm-kpi-card ${c.tone}">
        <div class="adm-kpi-head">
          <span class="adm-kpi-label">${c.label}</span>
          <span class="adm-kpi-icon">${c.icon}</span>
        </div>
        <strong class="adm-kpi-value">${c.val}</strong>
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
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          <span class="pill success">${b.student_count} ${bn ? "জন শিক্ষার্থী" : "Students"}</span>
          <button type="button" class="btn btn-sm toggle-batch-app-btn" data-batch-id="${b.id}" data-req="${b.require_approval ? 1 : 0}">
            ${b.require_approval ? (bn ? "ভর্তি অনুমোদন: চালু" : "Approval: ON") : (bn ? "ভর্তি অনুমোদন: অটো" : "Approval: Auto")}
          </button>
          <button type="button" class="btn btn-sm view-batch-students-btn" data-batch-id="${b.id}">
            ${bn ? "চেকলিস্ট দেখুন" : "View Students"}
          </button>
        </div>
      </div>`
      )
      .join("");

    $("batches-grid").querySelectorAll(".toggle-batch-app-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nextVal = Number(btn.dataset.req) ? 0 : 1;
        try {
          await api(`/api/admin/batches/${btn.dataset.batchId}/settings`, {
            method: "POST",
            body: { require_approval: nextVal },
          });
          showToast(bn ? "ব্যাচ অনুমোদন সেটিং আপডেট হয়েছে" : "Batch approval updated");
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    $("batches-grid").querySelectorAll(".view-batch-students-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        $("filter-batch").value = btn.dataset.batchId;
        if ($("sum-batch")) $("sum-batch").value = btn.dataset.batchId;
        switchTab("students");
        await loadStudents();
        await loadBatchSummary();
      });
    });

    // Populate batch dropdowns while preserving current selections
    const optsAll = `<option value="all">${bn ? "সব ব্যাচ (সকল শিক্ষার্থী)" : "All Batches (Everyone)"}</option>` +
      state.batches.map((b) => `<option value="${b.id}">${escapeHtml(b.name)} (${b.student_count})</option>`).join("");
    [
      { el: $("filter-batch"), def: "all" },
      { el: $("sum-batch"), def: "all" },
      { el: $("att-batch"), def: "all" },
      { el: $("res-batch"), def: "all" },
      { el: $("notice-batch"), def: "all" },
    ].forEach(({ el, def }) => {
      if (!el) return;
      const prev = el.value || def;
      el.innerHTML = optsAll;
      if ([...el.options].some((o) => o.value === prev)) {
        el.value = prev;
      } else {
        el.value = def;
      }
    });
    if ($("cu-batch")) {
      const prevCu = $("cu-batch").value;
      $("cu-batch").innerHTML = state.batches.map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join("");
      if (prevCu && [...$("cu-batch").options].some((o) => o.value === prevCu)) $("cu-batch").value = prevCu;
    }

    // Teacher Mentor Lists
    $("attention-list").innerHTML = state.needsAttention.length
      ? state.needsAttention
          .map(
            (st) => `
          <div class="card card-sm" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <div>
              <strong>${escapeHtml(st.name)} (${bn ? "রোল" : "Roll"}: ${escapeHtml(st.roll)})</strong>
              <div class="brand-subtitle">${escapeHtml(st.batch_name)} • ${bn ? "তাকবীর" : "Takbir"}: ${st.takbir_count}</div>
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
              <strong>${escapeHtml(r.student_name)} (${bn ? "রোল" : "Roll"}: ${escapeHtml(r.student_roll)})</strong>
              <span class="pill gold">${bn ? "দিন" : "Day"} ${r.day_number} • ${escapeHtml(r.waqt)}</span>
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
    const pendingStudents = state.students.filter((st) => st.approval_status === "pending" && st.role === "student");
    if ($("pending-approvals-card") && $("pending-approvals-list")) {
      $("pending-approvals-card").classList.toggle("hidden", pendingStudents.length === 0);
      if ($("pending-count-pill")) $("pending-count-pill").textContent = String(pendingStudents.length);
      $("pending-approvals-list").innerHTML = pendingStudents
        .map(
          (st) => `
        <div class="card card-sm" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <div>
            <strong>${escapeHtml(st.name)} (${bn ? "রোল" : "Roll"}: ${escapeHtml(st.roll)})</strong>
            <div class="brand-subtitle">${escapeHtml(st.batch_name)} • ${escapeHtml(st.contact)}</div>
          </div>
          <div style="display:flex; gap:8px;">
            <button type="button" class="btn btn-sm btn-primary approve-student-btn" data-sid="${st.id}" data-status="approved">${bn ? "অনুমোদন দিন" : "Accept"}</button>
            <button type="button" class="btn btn-sm reject-student-btn" data-sid="${st.id}" data-status="rejected" style="border-color:var(--status-danger); color:var(--status-danger);">${bn ? "বাতিল" : "Reject"}</button>
          </div>
        </div>`
        )
        .join("");
      $("pending-approvals-list").querySelectorAll(".approve-student-btn, .reject-student-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            await api(`/api/admin/students/${btn.dataset.sid}/approval`, {
              method: "POST",
              body: { status: btn.dataset.status },
            });
            showToast(btn.dataset.status === "approved" ? (bn ? "শিক্ষার্থী অনুমোদিত হয়েছে" : "Approved") : (bn ? "বাতিল করা হয়েছে" : "Rejected"));
            await loadAdminData();
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }

    $("students-tbody").innerHTML = state.students
      .map(
        (st) => {
          const stStatus = st.approval_status || "approved";
          const appBadge = st.role === "student" && stStatus !== "approved"
            ? `<br><span class="pill warn" style="font-size:0.7rem;">${stStatus === "pending" ? (bn ? "অপেক্ষমাণ" : "Pending") : (bn ? "বাতিল" : "Rejected")}</span>`
            : "";
          return `
      <tr>
        <td><strong>${escapeHtml(st.name)}</strong>${appBadge}</td>
        <td>${escapeHtml(st.roll)}</td>
        <td>${escapeHtml(st.batch_name)}</td>
        <td>${escapeHtml(st.contact)}</td>
        <td><span class="pill success">${st.takbir_count} / 200</span></td>
        <td>${st.days_logged} / 40</td>
        <td>${st.checklist_done}</td>
        <td>${st.quizzes_taken}</td>
        <td>
          <select class="select role-select" data-uid="${st.id}" data-prev-role="${escapeHtml(st.role)}" style="min-height:34px; padding:4px 8px; width:auto;">
            <option value="student" ${st.role === "student" ? "selected" : ""}>Student</option>
            <option value="scholar" ${st.role === "scholar" ? "selected" : ""}>Scholar</option>
            <option value="admin" ${st.role === "admin" ? "selected" : ""}>Admin</option>
          </select>
        </td>
        <td>${st.role === "student" ? `<button type="button" class="btn btn-sm btn-primary inspect-student-btn" data-sid="${st.id}">${bn ? "চেকলিস্ট দেখুন" : "Inspect"}</button>` : "—"}</td>
      </tr>`;
        }
      )
      .join("");

    $("students-tbody").querySelectorAll(".role-select").forEach((sel) => {
      sel.addEventListener("change", async () => {
        const prevRole = sel.dataset.prevRole || "student";
        const nextRole = sel.value;
        try {
          await api(`/api/admin/users/${sel.dataset.uid}/role`, {
            method: "POST",
            body: { role: nextRole },
          });
          sel.dataset.prevRole = nextRole;
          showToast(bn ? "রোল আপডেট হয়েছে" : "Role updated");
          await loadAdminData();
        } catch (err) {
          sel.value = prevRole;
          showToast(err.message);
        }
      });
    });

    $("students-tbody").querySelectorAll(".inspect-student-btn").forEach((btn) => {
      btn.addEventListener("click", () => inspectStudent(Number(btn.dataset.sid)));
    });
  }

  function populateInspectorDaySelect(bn) {
    const daySel = $("inspector-day-filter");
    if (!daySel) return;
    const prev = daySel.value || "1";
    let opts = "";
    for (let d = 1; d <= 30; d++) {
      opts += `<option value="${d}">${bn ? `দিন ${d}` : `Day ${d}`}</option>`;
    }
    opts += `<option value="history">${bn ? "সব লগ ইতিহাস" : "All Logged History"}</option>`;
    daySel.innerHTML = opts;
    if ([...daySel.options].some((o) => o.value === prev)) {
      daySel.value = prev;
    } else {
      daySel.value = "1";
    }
  }

  async function inspectStudent(sid) {
    try {
      const data = await api(`/api/admin/students/${sid}`);
      state.selectedStudentDetail = data;
      populateInspectorDaySelect(state.lang === "bn");
      const logs = data.checklist || [];
      if (logs.length > 0) {
        const latest = logs[logs.length - 1];
        if ($("inspector-month-filter")) $("inspector-month-filter").value = String(latest.month_number || 1);
        if ($("inspector-day-filter")) $("inspector-day-filter").value = String(latest.day_of_month || 1);
      } else {
        if ($("inspector-month-filter")) $("inspector-month-filter").value = "1";
        if ($("inspector-day-filter")) $("inspector-day-filter").value = "1";
      }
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
    const bn = state.lang === "bn";
    const { student, stats, prayers, checklist, extras = [], feedback = [], quiz_attempts = [] } = data;
    if ($("inspector-avatar")) {
      renderAvatarBox($("inspector-avatar"), student.avatar_url || "", student.name);
    }
    $("inspector-title").textContent = `${student.name} — ${student.batch_name} (${bn ? "রোল" : "Roll"}: ${student.roll})`;
    $("inspector-meta").innerHTML = `
      <span class="pill success">${bn ? "তাকবীরে উলা" : "Takbir-e-Ula"}: ${stats.total_takbir}/200</span>
      <span class="pill gold">${bn ? "স্ট্রিক" : "Streak"}: ${stats.streak} ${bn ? "দিন" : "Days"}</span>
      <span class="pill">${bn ? "শুরু" : "Started"}: ${escapeHtml(student.start_date || "—")}</span>
      <span class="pill">${bn ? "যোগাযোগ" : "Contact"}: ${escapeHtml(student.contact)}</span>
      <span class="pill">${bn ? "কুইজ" : "Quizzes"}: ${quiz_attempts.length}</span>
    `;

    $("inspector-prayers").innerHTML = prayers.length
      ? `<table><thead><tr><th>${bn ? "দিন" : "Day"}</th><th>${bn ? "ওয়াক্ত" : "Waqt"}</th><th>${bn ? "অবস্থা" : "Status"}</th><th>${bn ? "সময়" : "Time"}</th><th>${bn ? "কারণ / নোট" : "Reason / Note"}</th><th>${bn ? "জমার সময়" : "Submitted At"}</th><th>${bn ? "সংশোধন" : "Edit"}</th></tr></thead>
         <tbody>${prayers
           .map(
             (p) => `<tr>
               <td>${p.day_number}</td>
               <td>${escapeHtml(p.waqt)}</td>
               <td>${p.got_first_takbir ? "Takbir-e-Ula" : escapeHtml(p.prayed_status)}</td>
               <td>${escapeHtml(p.prayed_time || "—")}</td>
               <td>${escapeHtml(p.description || "—")}</td>
               <td><small>${escapeHtml(p.updated_at || "—")}</small></td>
               <td><button type="button" class="btn btn-sm fill-prayer-edit-btn" data-day="${p.day_number}" data-waqt="${escapeHtml(p.waqt)}" data-status="${escapeHtml(p.prayed_status)}" data-time="${escapeHtml(p.prayed_time || "")}" data-desc="${escapeHtml(p.description || "")}" data-dua="${p.dua_after ? "1" : "0"}" data-kalima="${p.kalima_tasbih ? "1" : "0"}">${bn ? "এডিট" : "Edit"}</button></td>
             </tr>`
           )
           .join("")}</tbody></table>`
      : `<p class="brand-subtitle">${bn ? "এখনো কোনো সালাত রেকর্ড করা হয়নি।" : "No prayer entries recorded yet."}</p>`;

    $("inspector-prayers").querySelectorAll(".fill-prayer-edit-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("adm-p-day").value = btn.dataset.day;
        $("adm-p-waqt").value = btn.dataset.waqt;
        $("adm-p-status").value = btn.dataset.status === "alone_ontime" ? "alone" : btn.dataset.status;
        $("adm-p-time").value = btn.dataset.time;
        $("adm-p-desc").value = btn.dataset.desc;
        $("adm-p-dua").checked = btn.dataset.dua === "1";
        $("adm-p-kalima").checked = btn.dataset.kalima === "1";
      });
    });

    const mFilter = $("inspector-month-filter").value || "1";
    populateInspectorDaySelect(bn);
    const dFilter = $("inspector-day-filter")?.value || "1";
    const clBox = $("inspector-checklist");
    const scorePill = $("inspector-cl-score-pill");

    if (mFilter !== "all" && dFilter !== "history" && state.checklistItems && state.checklistItems.length) {
      const dayLogs = checklist.filter(
        (c) => String(c.month_number) === mFilter && String(c.day_of_month) === dFilter
      );
      const byItemId = new Map(dayLogs.map((c) => [Number(c.item_id), c]));
      let doneCnt = 0;
      const rowsHtml = state.checklistItems
        .map((item) => {
          const log = byItemId.get(Number(item.id));
          const isDone = !!(log && log.completed);
          if (isDone) doneCnt += 1;
          const badge = isDone
            ? `<span class="pill success" style="padding:2px 8px; font-size:0.75rem;">${ADM_ICONS.check} ${bn ? "করেছে" : "Done"}</span>`
            : `<span class="pill warn" style="padding:2px 8px; font-size:0.75rem;">${ADM_ICONS.close} ${bn ? "করেনি" : "Not Done"}</span>`;
          return `<tr>
            <td><strong>${item.id}</strong></td>
            <td>${escapeHtml(bn ? item.title_bn : item.title_en)}</td>
            <td>${badge}</td>
            <td>${log ? log.count_value : 0}</td>
            <td>${escapeHtml((log && log.description) || "—")}</td>
            <td><small>${escapeHtml((log && log.updated_at) || "—")}</small></td>
          </tr>`;
        })
        .join("");
      if (scorePill) {
        scorePill.textContent = `M${mFilter}-D${dFilter}: ${doneCnt} / ${state.checklistItems.length}`;
      }
      clBox.innerHTML = `<table><thead><tr><th>#</th><th>${bn ? "আমল (২৫টি)" : "Deed (25 Items)"}</th><th>${bn ? "অবস্থা" : "Status"}</th><th>${bn ? "সংখ্যা" : "Count"}</th><th>${bn ? "কারণ / নোট" : "Reason / Note"}</th><th>${bn ? "সময়" : "Time"}</th></tr></thead><tbody>${rowsHtml}</tbody></table>`;
    } else {
      const filteredCl = mFilter === "all" ? checklist : checklist.filter((c) => String(c.month_number) === mFilter);
      if (scorePill) {
        const doneHist = filteredCl.filter((c) => c.completed).length;
        scorePill.textContent = `${bn ? "মোট লগ" : "Logs"}: ${doneHist}`;
      }
      clBox.innerHTML = filteredCl.length
        ? `<table><thead><tr><th>M/D</th><th>${bn ? "আমল" : "Deed"}</th><th>${bn ? "অবস্থা" : "Status"}</th><th>${bn ? "সংখ্যা" : "Count"}</th><th>${bn ? "কারণ / নোট" : "Reason / Note"}</th><th>${bn ? "সময়" : "Submitted At"}</th></tr></thead>
           <tbody>${filteredCl
             .map(
               (c) => `<tr>
                 <td>M${c.month_number}-D${c.day_of_month}</td>
                 <td>${escapeHtml(bn ? c.title_bn : c.title_en)}</td>
                 <td>${c.completed ? (bn ? "✓ করেছে" : "✓ Done") : (bn ? "✕ করেনি" : "✕ Pending")}</td>
                 <td>${c.count_value}</td>
                 <td>${escapeHtml(c.description || "—")}</td>
                 <td><small>${escapeHtml(c.updated_at || "—")}</small></td>
               </tr>`
             )
             .join("")}</tbody></table>`
        : `<p class="brand-subtitle">${bn ? "এখনো কোনো দৈনিক আমল রেকর্ড করা হয়নি।" : "No checklist deeds recorded yet."}</p>`;
    }

    // Render Extras, Feedback, and Quiz Attempts inside Student Inspector
    const fastingLabelMap = {
      none: bn ? "রোজা রাখেনি" : "Did not fast",
      mon_thu: bn ? "সোম ও বৃহঃ সুন্নত" : "Mon / Thu Sunnah",
      ayyam_beed: bn ? "আইয়ামে বীয (১৩-১৫)" : "Ayyamul Beed (13-15)",
      ramadan_fard: bn ? "ফরজ / ক্বাযা রোজা" : "Fard / Qaza Fast",
      other: bn ? "অন্যান্য নফল রোজা" : "Other Nafl Fast",
    };
    if ($("inspector-extras")) {
      $("inspector-extras").innerHTML = extras.length
        ? `<table><thead><tr><th>${bn ? "তারিখ" : "Date"}</th><th>${bn ? "রোজা" : "Fasting"}</th><th>${bn ? "কুরআন" : "Qur'an"}</th><th>${bn ? "সাদাকাহ/নোট" : "Sadaqah/Note"}</th></tr></thead>
           <tbody>${extras
             .map(
               (ex) => `<tr>
                 <td>${escapeHtml(ex.log_date)}</td>
                 <td>${escapeHtml(fastingLabelMap[ex.fasting_type] || ex.fasting_type || fastingLabelMap.none)}</td>
                 <td>${ex.quran_pages || 0}</td>
                 <td>${ex.sadaqah_done ? "✓ " : ""}${escapeHtml(ex.sadaqah_note || ex.journal_note || "—")}</td>
               </tr>`
             )
             .join("")}</tbody></table>`
        : `<p class="brand-subtitle">${bn ? "কোনো অতিরিক্ত আমল নেই।" : "No extras logged yet."}</p>`;
    }

    if ($("inspector-feedback")) {
      $("inspector-feedback").innerHTML = feedback.length
        ? feedback
            .map(
              (fb) => `<div class="card card-sm" style="background:var(--bg-subtle);">
                <div style="display:flex; justify-content:space-between; gap:6px; flex-wrap:wrap;">
                  <strong>${escapeHtml(fb.admin_name)}</strong>
                  <small class="brand-subtitle">${escapeHtml(fb.created_at)}</small>
                </div>
                <p style="margin:4px 0 0;">${escapeHtml(fb.message)}</p>
              </div>`
            )
            .join("")
        : `<p class="brand-subtitle">${bn ? "কোনো ফিডব্যাক পাঠানো হয়নি।" : "No feedback sent yet."}</p>`;
    }

    if ($("inspector-quizzes")) {
      $("inspector-quizzes").innerHTML = quiz_attempts.length
        ? `<table><thead><tr><th>${bn ? "কুইজ" : "Quiz"}</th><th>${bn ? "স্কোর" : "Score"}</th><th>${bn ? "তারিখ" : "Date"}</th></tr></thead>
           <tbody>${quiz_attempts
             .map(
               (qa) => {
                 const pct = qa.total_questions ? Math.round((qa.score / qa.total_questions) * 100) : 0;
                 return `<tr>
                   <td>${escapeHtml(bn ? qa.title_bn : qa.title_en)}</td>
                   <td><span class="pill success">${qa.score} / ${qa.total_questions} (${pct}%)</span></td>
                   <td><small>${escapeHtml(qa.created_at)}</small></td>
                 </tr>`;
               }
             )
             .join("")}</tbody></table>`
        : `<p class="brand-subtitle">${bn ? "এখনো কোনো কুইজ দেয়নি।" : "No quiz attempts yet."}</p>`;
    }
  }

  function renderResourcesAndQuizzes() {
    const bn = state.lang === "bn";
    const quizSel = $("quiz-resource-sel");
    const prevQuizRes = quizSel.value;
    quizSel.innerHTML = state.resources
      .map((r) => `<option value="${r.id}">${escapeHtml(bn ? r.title_bn : r.title_en)} (${escapeHtml(r.resource_type)})</option>`)
      .join("");
    if (prevQuizRes && [...quizSel.options].some((o) => o.value === prevQuizRes)) {
      quizSel.value = prevQuizRes;
    }

    $("admin-resources-list").innerHTML = state.resources
      .map(
        (r) => `
      <div class="card card-sm stack-sm">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong>${escapeHtml(bn ? r.title_bn : r.title_en)}</strong>
          <span class="pill gold">${r.question_count || 0} Qs</span>
        </div>
        <div class="brand-subtitle">${escapeHtml(r.batch_name || (bn ? "সব ব্যাচ" : "All Batches"))} • ${escapeHtml(r.created_at)}</div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          ${r.file_name ? `<button type="button" class="btn btn-sm adm-dl-pdf-btn" data-res-id="${r.id}" data-fname="${escapeHtml(r.file_name)}">${bn ? "PDF খুলুন" : "Open PDF"}</button>` : ""}
          ${r.batch_id !== null ? `<button type="button" class="btn btn-sm btn-primary adm-set-all-batch-btn" data-res-id="${r.id}">${bn ? "সব ব্যাচে পাঠান" : "Send to All Batches"}</button>` : ""}
          <button type="button" class="btn btn-sm adm-del-res-btn" data-res-id="${r.id}">${bn ? "মুছুন" : "Delete"}</button>
        </div>
      </div>`
      )
      .join("");

    $("admin-resources-list").querySelectorAll(".adm-dl-pdf-btn").forEach((btn) => {
      btn.addEventListener("click", () => downloadAuthenticatedFile(`/api/resources/${btn.dataset.resId}/download`, btn.dataset.fname));
    });

    $("admin-resources-list").querySelectorAll(".adm-set-all-batch-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/admin/resources/${btn.dataset.resId}/batch`, {
            method: "POST",
            body: { batch_id: "all" },
          });
          showToast(bn ? "সব ব্যাচের জন্য উন্মুক্ত করা হয়েছে" : "Updated to All Batches");
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    $("admin-resources-list").querySelectorAll(".adm-del-res-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/admin/resources/${btn.dataset.resId}`, { method: "DELETE" });
          showToast(bn ? "রিসোর্স মুছে ফেলা হয়েছে" : "Resource deleted");
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    $("admin-quiz-attempts").innerHTML = state.quizAttempts.length
      ? `<table><thead><tr><th>${bn ? "শিক্ষার্থী" : "Student"}</th><th>${bn ? "ব্যাচ" : "Batch"}</th><th>${bn ? "কুইজ" : "Quiz"}</th><th>${bn ? "স্কোর" : "Score"}</th><th>${bn ? "তারিখ" : "Date"}</th></tr></thead>
         <tbody>${state.quizAttempts
           .map(
             (a) => `<tr>
               <td>${escapeHtml(a.student_name)} (${escapeHtml(a.student_roll)})</td>
               <td>${escapeHtml(a.batch_name)}</td>
               <td>${escapeHtml(bn ? a.title_bn : a.title_en)}</td>
               <td><span class="pill success">${a.score} / ${a.total_questions}</span></td>
               <td>${escapeHtml(a.created_at)}</td>
             </tr>`
           )
           .join("")}</tbody></table>`
      : `<p class="brand-subtitle">${bn ? "এখনো কেউ কুইজ দেয়নি।" : "No quiz attempts yet."}</p>`;
  }

  function isEditingQA() {
    const qaList = $("admin-qa-list");
    if (!qaList) return false;
    if (document.activeElement && qaList.contains(document.activeElement)) {
      return true;
    }
    const inputs = qaList.querySelectorAll(".qa-ans-input");
    for (const inp of inputs) {
      if (inp.value !== (inp.dataset.initial || "")) {
        return true;
      }
    }
    return false;
  }

  function renderQA(force = false) {
    if (!force && isEditingQA()) {
      return;
    }
    const bn = state.lang === "bn";
    $("admin-qa-list").innerHTML = state.qa
      .map(
        (q) => `
      <article class="card card-sm stack-sm">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong>${escapeHtml(q.title)}</strong>
          ${q.scholar_verified ? `<span class="pill success">${ADM_ICONS.check} ${bn ? "স্কলার যাচাইকৃত" : "Scholar Verified"}</span>` : `<span class="pill warn">${bn ? "উত্তরের অপেক্ষায়" : "Needs Review"}</span>`}
        </div>
        <p style="margin:0;">${escapeHtml(q.question_text)}</p>
        <small class="brand-subtitle">${escapeHtml(q.student_name)} (${bn ? "রোল" : "Roll"}: ${escapeHtml(q.student_roll)}) • ${escapeHtml(q.batch_name)}</small>
        <form class="qa-answer-form stack-sm" data-qid="${q.id}">
          <textarea class="textarea qa-ans-input" data-initial="${escapeHtml(q.answer_text || "")}" required placeholder="${bn ? "উত্তর লিখুন..." : "Write answer..."}">${escapeHtml(q.answer_text || "")}</textarea>
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
              <input type="checkbox" class="qa-scholar-chk" ${q.scholar_verified ? "checked" : ""} />
              <span>${bn ? "Scholar Verified (স্কলার যাচাইকৃত)" : "Scholar Verified"}</span>
            </label>
            <div style="display:flex; gap:8px;">
              <button type="button" class="btn btn-sm qa-delete-btn" data-qid="${q.id}">${bn ? "মুছুন" : "Delete"}</button>
              <button type="submit" class="btn btn-sm btn-primary">${bn ? "উত্তর সেভ করুন" : "Save Answer"}</button>
            </div>
          </div>
        </form>
      </article>`
      )
      .join("");

    $("admin-qa-list").querySelectorAll(".qa-delete-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/admin/qa/${btn.dataset.qid}`, { method: "DELETE" });
          showToast(bn ? "প্রশ্ন মুছে ফেলা হয়েছে" : "Question deleted");
          await loadAdminData(true);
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
          showToast(bn ? "উত্তর সংরক্ষিত হয়েছে" : "Answer saved");
          await loadAdminData(true);
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  function renderAdminNotices() {
    const box = $("admin-notices-list");
    if (!box) return;
    const bn = state.lang === "bn";
    if (!state.notices.length) {
      box.innerHTML = `<p class="brand-subtitle">${bn ? "এখনো কোনো নোটিশ প্রকাশিত হয়নি।" : "No notices published yet."}</p>`;
      return;
    }
    box.innerHTML = state.notices
      .map(
        (n) => `
      <div class="card card-sm stack-sm" style="background:var(--bg-subtle);">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <strong>${escapeHtml(bn ? n.title_bn : n.title_en)}</strong>
          <span class="pill gold">${escapeHtml(n.batch_name || (bn ? "সব ব্যাচ" : "All Batches"))}</span>
        </div>
        <p style="margin:0; color:var(--text-secondary);">${escapeHtml(bn ? n.body_bn : n.body_en)}</p>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <small class="brand-subtitle">${escapeHtml(n.created_at || "")}</small>
          <button type="button" class="btn btn-sm adm-del-notice-btn" data-nid="${n.id}" style="border-color:var(--status-danger); color:var(--status-danger);">${bn ? "মুছুন" : "Delete"}</button>
        </div>
      </div>`
      )
      .join("");

    box.querySelectorAll(".adm-del-notice-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/admin/notices/${btn.dataset.nid}`, { method: "DELETE" });
          showToast(bn ? "নোটিশ মুছে ফেলা হয়েছে" : "Notice deleted");
          await loadAdminData(true);
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  function renderAdminAttendance() {
    const bn = state.lang === "bn";
    const data = state.attendanceData || { sessions: [], attendance: [] };
    const pol = data.policy || {};
    const editingPolicy = $("att-policy-form") && $("att-policy-form").contains(document.activeElement);
    if (!editingPolicy) {
      if ($("att-policy-strict")) $("att-policy-strict").checked = Number(pol.require_active_session || 0) === 1;
      if ($("att-policy-device")) $("att-policy-device").checked = pol.require_device_lock === undefined ? true : Number(pol.require_device_lock) === 1;
      if ($("att-policy-lat")) $("att-policy-lat").value = pol.center_lat !== null && pol.center_lat !== undefined ? pol.center_lat : "";
      if ($("att-policy-lng")) $("att-policy-lng").value = pol.center_lng !== null && pol.center_lng !== undefined ? pol.center_lng : "";
      if ($("att-policy-radius")) $("att-policy-radius").value = pol.radius_m || 50;
      if ($("att-policy-ip")) $("att-policy-ip").value = pol.allowed_ip || "";
    }
    if ($("adm-att-policy-badge")) {
      const locks = [];
      if (Number(pol.require_active_session || 0) === 1) locks.push(bn ? "Strict সেশন" : "Strict Session");
      if (pol.require_device_lock === undefined || Number(pol.require_device_lock) === 1) locks.push(bn ? "ডিভাইস লক" : "Device Lock");
      if (pol.center_lat !== null && pol.center_lat !== undefined) locks.push(`GPS ${pol.radius_m || 50}m`);
      if (pol.allowed_ip) locks.push("IP");
      $("adm-att-policy-badge").textContent = locks.length ? locks.join(" • ") : (bn ? "উন্মুক্ত" : "Open");
    }
    if ($("adm-att-active-code-pill")) {
      if (data.sessions && data.sessions.length) {
        const s0 = data.sessions[0];
        const bLabel = s0.batch_name || (bn ? "সব ব্যাচ" : "All");
        const expText = s0.expires_at ? ` • ${bn ? "মেয়াদ" : "Exp"}: ${s0.expires_at.slice(11, 16)}` : "";
        $("adm-att-active-code-pill").textContent = `${bn ? "সক্রিয় পিন" : "Active PIN"}: ${s0.access_code} (${bLabel})${expText}`;
        $("adm-att-active-code-pill").className = "pill success";
      } else if (Number(pol.require_active_session || 0) === 1) {
        $("adm-att-active-code-pill").textContent = bn ? "সেশন বন্ধ (Strict Mode: বাইরে থেকে হাজিরা বন্ধ)" : "Session Closed (Strict Mode)";
        $("adm-att-active-code-pill").className = "pill warn";
      } else {
        $("adm-att-active-code-pill").textContent = bn ? "স্বয়ংক্রিয় হাজিরা চালু (কোড ছাড়াই Check-In)" : "Auto Attendance Active (1-Tap Check-In)";
        $("adm-att-active-code-pill").className = "pill gold";
      }
    }
    if ($("admin-attendance-table")) {
      const rows = data.attendance || [];
      const calcDur = (cin, cout) => {
        if (!cin || !cout) return "—";
        const ms = Date.parse(cout) - Date.parse(cin);
        if (!Number.isFinite(ms) || ms < 0) return "—";
        const mins = Math.round(ms / 60000);
        if (mins < 60) return bn ? `${mins} মিঃ` : `${mins}m`;
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return bn ? `${h} ঘঃ ${m} মিঃ` : `${h}h ${m}m`;
      };
      $("admin-attendance-table").innerHTML = rows.length
        ? `<table><thead><tr><th>${bn ? "শিক্ষার্থী" : "Student"}</th><th>${bn ? "ব্যাচ" : "Batch"}</th><th>${bn ? "প্রবেশ (Check-In)" : "Check-In"}</th><th>${bn ? "প্রস্থান (Check-Out)" : "Check-Out"}</th><th>${bn ? "সময়কাল" : "Duration"}</th><th>${bn ? "মোড, লোকেশন ও ডিভাইস" : "Mode, GPS & Device"}</th></tr></thead>
           <tbody>${rows
             .map(
               (r) => {
                 const distTxt = r.check_in_distance_m !== null && r.check_in_distance_m !== undefined ? ` • ${ADM_ICONS.pin} ${Math.round(Number(r.check_in_distance_m))}m` : "";
                 const devTxt = r.device_id ? ` • ${ADM_ICONS.device} ${escapeHtml(String(r.device_id).slice(0, 8))}` : "";
                 return `<tr>
                 <td><strong>${escapeHtml(r.student_name)}</strong> (${escapeHtml(r.student_roll)})</td>
                 <td>${escapeHtml(r.batch_name)}</td>
                 <td><span class="pill success">${escapeHtml(r.check_in_at)}</span></td>
                 <td>${r.check_out_at ? `<span class="pill">${escapeHtml(r.check_out_at)}</span>` : `<span class="pill warn">${bn ? "ক্লাসে আছে" : "In Class"}</span>`}</td>
                 <td><strong>${calcDur(r.check_in_at, r.check_out_at)}</strong></td>
                 <td><small>${escapeHtml(r.verified_code || "AUTO")} • ${escapeHtml(r.ip_address || "—")}${distTxt}${devTxt}</small></td>
               </tr>`;
               }
             )
             .join("")}</tbody></table>`
        : `<p class="brand-subtitle">${bn ? "এই তারিখে এখনো কোনো হাজিরা রেকর্ড হয়নি। শিক্ষার্থীরা Check-In করলে সাথে সাথে এখানে প্রবেশ/প্রস্থান সময় দেখাবে।" : "No attendance logged for this date yet. Check-Ins appear here in real time."}</p>`;
    }
  }

  function renderBatchSummary() {
    const d = state.batchSummaryData;
    const bn = state.lang === "bn";
    if (!d || !$("batch-summary-wrap")) return;
    const isSingleDay = d.start_date === d.end_date;
    const items = d.items || [];
    const students = d.students || [];
    if ($("batch-summary-meta")) {
      $("batch-summary-meta").textContent = bn
        ? `তারিখ: ${d.start_date} থেকে ${d.end_date} (${d.total_days} দিন) • শিক্ষার্থী: ${students.length} জন`
        : `Range: ${d.start_date} to ${d.end_date} (${d.total_days} day(s)) • Students: ${students.length}`;
    }
    if (!students.length) {
      $("batch-summary-wrap").innerHTML = `<p class="brand-subtitle">${bn ? "নির্বাচিত ব্যাচে কোনো অনুমোদিত শিক্ষার্থী নেই।" : "No approved students in selection."}</p>`;
      return;
    }
    const itemHeaders = items
      .map((it) => `<th title="${escapeHtml(bn ? it.title_bn : it.title_en)}" style="text-align:center; padding:4px 3px; font-size:0.72rem; min-width:24px;">${it.id}</th>`)
      .join("");
    const bodyRows = students
      .map((st) => {
        const cells = items
          .map((it) => {
            const cnt = Number((st.checklist_by_item && st.checklist_by_item[String(it.id)]) || 0);
            if (isSingleDay) {
              return cnt > 0
                ? `<td style="text-align:center; color:var(--accent-primary); font-weight:700; padding:3px;">${ADM_ICONS.check}</td>`
                : `<td style="text-align:center; color:var(--status-danger); opacity:0.65; padding:3px;">${ADM_ICONS.close}</td>`;
            }
            const okRatio = cnt >= d.total_days;
            return `<td style="text-align:center; padding:3px; font-size:0.72rem; font-weight:${cnt > 0 ? "600" : "400"}; color:${okRatio ? "var(--accent-primary)" : cnt > 0 ? "var(--accent-gold)" : "var(--text-muted)"};">${cnt}</td>`;
          })
          .join("");
        return `<tr>
          <td style="white-space:nowrap; font-size:0.78rem; padding:4px 6px;"><strong>${escapeHtml(st.name)}</strong> (${escapeHtml(st.roll)})</td>
          <td style="text-align:center; font-size:0.78rem; padding:4px;">${st.takbir_count}</td>
          <td style="text-align:center; font-size:0.78rem; padding:4px;"><span class="pill ${st.pct >= 70 ? "success" : "gold"}" style="padding:1px 6px; font-size:0.72rem;">${st.pct}%</span></td>
          ${cells}
        </tr>`;
      })
      .join("");
    $("batch-summary-wrap").innerHTML = `
      <table style="border-collapse:collapse; width:100%;">
        <thead><tr>
          <th style="text-align:left; font-size:0.78rem; padding:4px 6px;">${bn ? "শিক্ষার্থী (রোল)" : "Student (Roll)"}</th>
          <th style="text-align:center; font-size:0.75rem; padding:4px;">${bn ? "তাকবীর" : "Takbir"}</th>
          <th style="text-align:center; font-size:0.75rem; padding:4px;">%</th>
          ${itemHeaders}
        </tr></thead>
        <tbody>${bodyRows}</tbody>
      </table>`;
    if ($("batch-summary-legend")) {
      $("batch-summary-legend").innerHTML = items
        .map((it) => `<div><strong>${it.id}.</strong> ${escapeHtml(bn ? it.title_bn : it.title_en)}</div>`)
        .join("");
    }
  }

  async function loadBatchSummary() {
    const today = todayLocalStr();
    if ($("sum-start-date") && !$("sum-start-date").value) $("sum-start-date").value = today;
    if ($("sum-end-date") && !$("sum-end-date").value) $("sum-end-date").value = $("sum-start-date").value || today;
    const bid = $("sum-batch")?.value || $("filter-batch")?.value || "all";
    const sDate = $("sum-start-date")?.value || today;
    const eDate = $("sum-end-date")?.value || sDate;
    try {
      state.batchSummaryData = await api(
        `/api/admin/batches/summary?batch_id=${encodeURIComponent(bid)}&start_date=${encodeURIComponent(sDate)}&end_date=${encodeURIComponent(eDate)}`
      );
      renderBatchSummary();
    } catch (err) {
      showToast(err.message);
    }
  }

  async function loadAdminAttendance() {
    const today = todayLocalStr();
    if ($("att-date") && !$("att-date").value) $("att-date").value = today;
    const bid = $("att-batch")?.value || "all";
    const dt = $("att-date")?.value || today;
    try {
      state.attendanceData = await api(`/api/admin/attendance?batch_id=${encodeURIComponent(bid)}&date=${encodeURIComponent(dt)}`);
      renderAdminAttendance();
    } catch (e) {}
  }

  function renderAll(forceQA = false) {
    renderOverview();
    renderAdminAttendance();
    renderStudentsTable();
    if (state.selectedStudentDetail) renderStudentInspector();
    renderBatchSummary();
    renderResourcesAndQuizzes();
    renderAdminNotices();
    renderQA(forceQA);
  }

  async function loadStudents() {
    const bid = $("filter-batch").value || "all";
    const search = $("search-student").value.trim();
    const res = await api(`/api/admin/students?batch_id=${encodeURIComponent(bid)}&search=${encodeURIComponent(search)}`);
    state.students = res.students || [];
    renderStudentsTable();
  }

  async function loadAdminData(forceQA = false) {
    const bid = $("filter-batch")?.value || "all";
    const search = ($("search-student")?.value || "").trim();
    const today = todayLocalStr();
    if ($("att-date") && !$("att-date").value) $("att-date").value = today;
    if ($("sum-start-date") && !$("sum-start-date").value) $("sum-start-date").value = today;
    if ($("sum-end-date") && !$("sum-end-date").value) $("sum-end-date").value = today;
    const attBid = $("att-batch")?.value || "all";
    const attDt = $("att-date")?.value || today;
    const [meRes, ov, st, res, qa, att, clsAtt, itemsRes, noticesRes, sylRes] = await Promise.all([
      api("/api/me"),
      api("/api/admin/overview"),
      api(`/api/admin/students?batch_id=${encodeURIComponent(bid)}&search=${encodeURIComponent(search)}`),
      api("/api/resources"),
      api("/api/qa"),
      api("/api/admin/quiz-attempts"),
      api(`/api/admin/attendance?batch_id=${encodeURIComponent(attBid)}&date=${encodeURIComponent(attDt)}`),
      state.checklistItems.length ? Promise.resolve({ items: state.checklistItems }) : api("/api/checklist/items"),
      api("/api/notices"),
      api("/api/admin/syllabus").catch(() => ({ items: [] })),
    ]);
    state.user = meRes.user || state.user;
    state.batches = ov.batches || [];
    state.summary = ov.summary || {};
    state.recentReasons = ov.recent_reasons || [];
    state.needsAttention = ov.needs_attention || [];
    state.students = st.students || [];
    state.resources = res.resources || [];
    state.qa = qa.questions || [];
    state.notices = noticesRes.notices || [];
    state.quizAttempts = att.attempts || [];
    state.attendanceData = clsAtt || state.attendanceData;
    state.checklistItems = itemsRes.items || state.checklistItems;
    state.syllabusItems = sylRes.items || [];

    $("admin-login-view").classList.add("hidden");
    $("admin-app-view").classList.remove("hidden");
    if ($("adm-mobile-nav")) $("adm-mobile-nav").classList.remove("hidden");
    $("admin-logout-btn").classList.remove("hidden");
    $("admin-live-pill").classList.remove("hidden");
    if ($("adm-profile-open-btn")) {
      $("adm-profile-open-btn").classList.remove("hidden");
      $("adm-profile-open-btn").style.display = "inline-flex";
    }
    renderAdminProfileUI();
    renderAll(forceQA);
    renderAdminDivisions();
    if (!state.batchSummaryData) {
      loadBatchSummary();
    }
  }

  let admDivSubtab = "general";
  let admAlimPartFilter = "all";
  let admSelectedBatchId = 0; // 0 = All Batches, >0 = specific batch_id
  let admGenReaderFolder = null;
  let admGenReaderSlideIdx = 0;
  let admAlimReaderChapter = null;
  let admAlimReaderSlideIdx = 0;

  function isItemUnlockedForBatch(it, batchId) {
    if (!it) return false;
    const un = Array.isArray(it.unlocked_batches) ? it.unlocked_batches : [];
    const lk = Array.isArray(it.locked_batches) ? it.locked_batches : [];
    const bid = Number(batchId || 0);
    if (bid === 0) return un.includes(0);
    return un.includes(bid) || (un.includes(0) && !lk.includes(bid));
  }

  function formatUnlockedBatches(it) {
    const isBn = state.lang === "bn";
    const un = Array.isArray(it.unlocked_batches) ? it.unlocked_batches : [];
    const lk = Array.isArray(it.locked_batches) ? it.locked_batches : [];
    const batches = state.batches || [];
    const labels = [];
    if (un.includes(0)) {
      labels.push(isBn ? "সব ব্যাচ" : "All");
    }
    batches.forEach((b) => {
      if (un.includes(b.id)) {
        labels.push(b.name.split(" ")[0]);
      } else if (un.includes(0) && lk.includes(b.id)) {
        labels.push(`${b.name.split(" ")[0]} (লকড)`);
      }
    });
    return labels.length ? labels.join(", ") : (isBn ? "কোনো ব্যাচেই আনলক নয়" : "Locked for all");
  }

  function renderBatchChipsHtml(it) {
    const un = Array.isArray(it.unlocked_batches) ? it.unlocked_batches : [];
    const batches = state.batches || [];
    const allChipActive = un.includes(0);
    const chips = [
      `<button type="button" class="btn btn-sm ${allChipActive ? "btn-primary" : ""}" style="padding:2px 7px; font-size:0.75rem;" data-adm-batch-chip="${it.id}" data-adm-chip-bid="0" data-adm-chip-next="${allChipActive ? 1 : 0}">${allChipActive ? ADM_ICONS.check + " " : ""}সব ব্যাচ</button>`,
      ...batches.map((b) => {
        const active = isItemUnlockedForBatch(it, b.id);
        const shortName = escapeHtml(b.name.split(" ")[0]);
        return `<button type="button" class="btn btn-sm ${active ? "btn-primary" : ""}" style="padding:2px 7px; font-size:0.75rem;" data-adm-batch-chip="${it.id}" data-adm-chip-bid="${b.id}" data-adm-chip-next="${active ? 1 : 0}">${active ? ADM_ICONS.check + " " : ""}${shortName}</button>`;
      }),
    ];
    return `<div style="display:flex; gap:4px; flex-wrap:wrap; margin-top:4px; align-items:center;"><small class="brand-subtitle">ব্যাচ:</small>${chips.join("")}</div>`;
  }

  async function toggleSyllabusLock(payload, toastText) {
    try {
      await api("/api/admin/syllabus/lock", { method: "POST", body: payload });
      showToast(toastText || (state.lang === "bn" ? "লক স্ট্যাটাস আপডেট হয়েছে" : "Updated"));
      await loadAdminData();
    } catch (err) {
      showToast(err.message);
    }
  }

  async function deleteSyllabusFolder(division, folderName) {
    const isBn = state.lang === "bn";
    if (!window.confirm(isBn ? `"${folderName}" ফোল্ডারের সব আইটেম কি D1 থেকে মুছে ফেলতে চান?` : `Delete all items in "${folderName}"?`)) return;
    try {
      await api("/api/admin/syllabus/delete-folder", {
        method: "POST",
        body: { division, folder_name: folderName },
      });
      showToast(isBn ? "ফোল্ডার মুছে ফেলা হয়েছে" : "Folder deleted");
      await loadAdminData();
    } catch (err) {
      showToast(err.message);
    }
  }

  function openAdmGenSlideDeck(serial, slideIdx = 0) {
    const folders = Array.isArray(window.GENERAL_SYLLABUS_DATA) ? window.GENERAL_SYLLABUS_DATA : [];
    const fld = folders.find((f) => Number(f.serial) === Number(serial));
    if (!fld || !Array.isArray(fld.slides) || fld.slides.length === 0) return;
    admGenReaderFolder = fld;
    admGenReaderSlideIdx = Math.max(0, Math.min(slideIdx, fld.slides.length - 1));
    const slide = fld.slides[admGenReaderSlideIdx];
    const isBn = state.lang === "bn";
    const box = $("adm-gen-slide-reader");
    if (!box) return;
    box.classList.remove("hidden");
    $("adm-gen-reader-folder-badge").textContent = fld.folder;
    $("adm-gen-reader-slide-title").textContent = slide.slideTitle;
    $("adm-gen-reader-slide-sub").textContent = slide.subtitle || "";
    $("adm-gen-reader-slide-counter").textContent = `${isBn ? "স্লাইড" : "Slide"} ${admGenReaderSlideIdx + 1} / ${fld.slides.length}`;
    if ($("adm-gen-reader-slide-pills")) {
      $("adm-gen-reader-slide-pills").innerHTML = fld.slides.map((_, idx) => `
        <button type="button" class="btn btn-sm ${idx === admGenReaderSlideIdx ? "btn-primary" : ""}" data-adm-jump-gen="${idx}">${isBn ? "স্লাইড" : "Slide"} ${idx + 1}</button>
      `).join("");
      $("adm-gen-reader-slide-pills").querySelectorAll("[data-adm-jump-gen]").forEach((b) => {
        b.addEventListener("click", () => openAdmGenSlideDeck(fld.serial, Number(b.dataset.admJumpGen)));
      });
    }
    $("adm-gen-reader-left").innerHTML = (slide.left || []).map((t) => `<li>${escapeHtml(t)}</li>`).join("");
    $("adm-gen-reader-right").innerHTML = (slide.right || []).map((t) => `<li>${escapeHtml(t)}</li>`).join("");
    $("adm-gen-reader-prev").disabled = admGenReaderSlideIdx <= 0;
    $("adm-gen-reader-next").disabled = admGenReaderSlideIdx >= fld.slides.length - 1;
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function openAdmGenPdfViewer(relPath, titleText) {
    const box = $("adm-gen-pdf-viewer");
    const frame = $("adm-gen-pdf-frame");
    const titleEl = $("adm-gen-pdf-viewer-title");
    const tabLink = $("adm-gen-pdf-newtab");
    if (!box || !frame) return;
    const tokQ = state.token ? `&token=${encodeURIComponent(state.token)}` : "";
    const pdfUrl = `/api/syllabus-pdf?path=${encodeURIComponent(relPath)}${tokQ}`;
    if (titleEl) titleEl.textContent = titleText || relPath;
    if (tabLink) tabLink.href = pdfUrl;
    frame.src = pdfUrl;
    box.classList.remove("hidden");
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function openAdmAlimSlideDeck(chapterId, slideIdx = 0) {
    const parts = Array.isArray(window.ALIM_SYLLABUS_DATA) ? window.ALIM_SYLLABUS_DATA : [];
    let foundPart = null;
    let foundChapter = null;
    for (const pt of parts) {
      const ch = (pt.chapters || []).find((c) => c.id === chapterId);
      if (ch) {
        foundPart = pt;
        foundChapter = ch;
        break;
      }
    }
    if (!foundChapter) return;
    admAlimReaderChapter = foundChapter;
    admAlimReaderSlideIdx = Math.max(0, Math.min(slideIdx, foundChapter.slides.length - 1));
    const slide = foundChapter.slides[admAlimReaderSlideIdx];
    const isBn = state.lang === "bn";
    const box = $("adm-alim-slide-reader");
    if (!box) return;
    box.classList.remove("hidden");
    $("adm-alim-reader-part-badge").textContent = isBn ? foundPart.partTitleBn : foundPart.partTitleEn;
    $("adm-alim-reader-chapter-title").textContent = `${foundChapter.serial}. ${isBn ? foundChapter.titleBn : foundChapter.titleEn} (${isBn ? "পৃষ্ঠা" : "p."} ${foundChapter.pageRange})`;
    $("adm-alim-reader-slide-title").textContent = slide.slideTitle;
    $("adm-alim-reader-slide-counter").textContent = `${isBn ? "স্লাইড" : "Slide"} ${admAlimReaderSlideIdx + 1} / ${foundChapter.slides.length}`;
    if ($("adm-alim-reader-slide-pills")) {
      $("adm-alim-reader-slide-pills").innerHTML = foundChapter.slides.map((_, idx) => `
        <button type="button" class="btn btn-sm ${idx === admAlimReaderSlideIdx ? "btn-primary" : ""}" data-adm-jump-alim="${idx}">${isBn ? "স্লাইড" : "Slide"} ${idx + 1}</button>
      `).join("");
      $("adm-alim-reader-slide-pills").querySelectorAll("[data-adm-jump-alim]").forEach((b) => {
        b.addEventListener("click", () => openAdmAlimSlideDeck(foundChapter.id, Number(b.dataset.admJumpAlim)));
      });
    }
    $("adm-alim-reader-points").innerHTML = (slide.points || []).map((pt) => `<li>${escapeHtml(pt)}</li>`).join("");
    $("adm-alim-reader-ref").textContent = slide.ref ? `${isBn ? "সূত্র:" : "Ref:"} ${slide.ref}` : "";
    $("adm-alim-reader-prev").disabled = admAlimReaderSlideIdx <= 0;
    $("adm-alim-reader-next").disabled = admAlimReaderSlideIdx >= foundChapter.slides.length - 1;
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderAdminDivisions() {
    const isBn = state.lang === "bn";
    const items = state.syllabusItems || [];
    const batches = state.batches || [];

    // Populate batch selectors cleanly
    const populateBatchSel = (selEl, selectedVal) => {
      if (!selEl) return;
      const cur = String(selectedVal ?? selEl.value ?? "0");
      selEl.innerHTML = `<option value="0">${isBn ? "সকল ব্যাচ (All Batches)" : "All Batches"}</option>` +
        batches.map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join("");
      if ([...selEl.options].some((o) => o.value === cur)) {
        selEl.value = cur;
      } else {
        selEl.value = "0";
      }
    };
    populateBatchSel($("adm-syl-batch-select"), admSelectedBatchId);
    admSelectedBatchId = Number($("adm-syl-batch-select")?.value || 0);
    populateBatchSel($("adm-syl-batch-id"));

    const activeBatchName =
      admSelectedBatchId === 0
        ? (isBn ? "সকল ব্যাচ" : "All Batches")
        : (batches.find((b) => b.id === admSelectedBatchId)?.name || `Batch #${admSelectedBatchId}`);
    if ($("adm-syl-batch-hint")) {
      $("adm-syl-batch-hint").textContent = isBn
        ? `সক্রিয় টার্গেট: ${activeBatchName} — নিচের আনলক/লক বাটনগুলো শুধু "${activeBatchName}"-এ প্রযোজ্য হবে (অথবা প্রতিটি আইটেমের ব্যাচ পিল দিয়ে আলাদা ব্যাচ বেছে নিন)।`
        : `Target: ${activeBatchName}`;
    }

    const genItems = items.filter((it) => it.division === "general");
    const alimItems = items.filter((it) => it.division === "alim");
    const unlockedCount = items.filter((it) => isItemUnlockedForBatch(it, admSelectedBatchId)).length;

    if ($("adm-div-summary-pill")) {
      $("adm-div-summary-pill").textContent = isBn
        ? `${activeBatchName}: ${unlockedCount}/${items.length} আনলকড`
        : `${activeBatchName}: ${unlockedCount}/${items.length} Unlocked`;
    }
    if ($("adm-div-subtab-general")) {
      const genUn = genItems.filter((it) => isItemUnlockedForBatch(it, admSelectedBatchId)).length;
      $("adm-div-subtab-general").textContent = isBn ? `জেনারেল বিভাগ (${genUn}/${genItems.length})` : `General (${genUn}/${genItems.length})`;
      $("adm-div-subtab-general").classList.toggle("btn-primary", admDivSubtab === "general");
    }
    if ($("adm-div-subtab-alim")) {
      const alimUn = alimItems.filter((it) => isItemUnlockedForBatch(it, admSelectedBatchId)).length;
      $("adm-div-subtab-alim").textContent = isBn ? `আলেম বিভাগ (${alimUn}/${alimItems.length})` : `Alim (${alimUn}/${alimItems.length})`;
      $("adm-div-subtab-alim").classList.toggle("btn-primary", admDivSubtab === "alim");
    }
    if ($("adm-div-general-panel")) $("adm-div-general-panel").classList.toggle("hidden", admDivSubtab !== "general");
    if ($("adm-div-alim-panel")) $("adm-div-alim-panel").classList.toggle("hidden", admDivSubtab !== "alim");

    const q = ($("adm-syl-search")?.value || "").trim().toLowerCase();
    const tokQ = state.token ? `&token=${encodeURIComponent(state.token)}` : "";

    const genDbByPath = new Map();
    genItems.forEach((it) => { if (it.pdf_path) genDbByPath.set(it.pdf_path, it); });
    const alimDbByKey = new Map();
    alimItems.forEach((it) => alimDbByKey.set(`${it.folder_name}::${it.title_bn}`, it));

    // General Division Panel (mirroring student panel + Per-Batch Lock/Unlock/Delete/Read)
    const genListEl = $("adm-syl-general-list");
    if (genListEl) {
      const folders = Array.isArray(window.GENERAL_SYLLABUS_DATA) ? window.GENERAL_SYLLABUS_DATA : [];
      const activeFolders = folders
        .map((fld) => {
          const folderDbRows = genItems.filter((it) => it.folder_name === fld.folder);
          const pdfs = (fld.pdfs || [])
            .map((p) => ({ ...p, dbItem: genDbByPath.get(p.rel_path) || null }))
            .filter((p) => p.dbItem !== null);
          return { ...fld, pdfs, folderDbRows };
        })
        .filter((fld) => fld.pdfs.length > 0 && (!q || fld.folder.toLowerCase().includes(q) || fld.pdfs.some((p) => `${p.name} ${p.filename}`.toLowerCase().includes(q))));

      genListEl.innerHTML = activeFolders.length
        ? activeFolders.map((fld) => {
            const unCount = fld.pdfs.filter((p) => isItemUnlockedForBatch(p.dbItem, admSelectedBatchId)).length;
            const allUnlocked = unCount === fld.pdfs.length;
            return `
              <details class="card card-sm stack-sm" ${q ? "open" : ""}>
                <summary style="cursor:pointer; font-weight:600; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                  <span style="display:inline-flex; align-items:center; gap:8px;">${ADM_ICONS.folder} ${escapeHtml(fld.folder)}</span>
                  <span style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                    <span class="pill ${unCount > 0 ? "success" : "warn"}">${unCount > 0 ? `${ADM_ICONS.unlock} ${unCount}/${fld.pdfs.length}` : `${ADM_ICONS.lock} ০/${fld.pdfs.length}`}</span>
                    ${fld.slides && fld.slides.length ? `<span class="pill gold">${fld.slides.length} স্লাইড</span>` : ""}
                  </span>
                </summary>
                <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px; padding:6px 8px; background:var(--bg-subtle); border-radius:8px; align-items:center;">
                  ${fld.slides && fld.slides.length ? `<button type="button" class="btn btn-gold btn-sm" data-adm-gen-slides="${fld.serial}">${ADM_ICONS.slides} স্লাইড পড়ুন (${fld.slides.length})</button>` : ""}
                  <button type="button" class="btn btn-sm ${allUnlocked ? "" : "btn-primary"}" data-adm-folder-lock="${allUnlocked ? 1 : 0}" data-adm-folder-div="general" data-adm-folder-name="${escapeHtml(fld.folder)}">${allUnlocked ? `${ADM_ICONS.lock} ফোল্ডার লক (${escapeHtml(activeBatchName)})` : `${ADM_ICONS.unlock} ফোল্ডার আনলক (${escapeHtml(activeBatchName)})`}</button>
                  <button type="button" class="btn btn-sm" data-adm-folder-del="general" data-adm-folder-name="${escapeHtml(fld.folder)}">${ADM_ICONS.trash} ফোল্ডার মুছুন</button>
                </div>
                <div class="stack-sm" style="margin-top:8px;">
                  ${fld.pdfs.map((pdf) => {
                    const unlockedHere = isItemUnlockedForBatch(pdf.dbItem, admSelectedBatchId);
                    const locked = !unlockedHere;
                    return `
                      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 10px; border:1px solid var(--border-hairline); border-radius:8px;">
                        <div style="flex:1; min-width:220px;">
                          <span class="pill ${locked ? "warn" : "success"}" style="margin-right:6px;">${locked ? `${ADM_ICONS.lock} লকড` : `${ADM_ICONS.unlock} আনলকড`}</span>
                          <span class="pill" style="margin-right:6px;">Part ${pdf.part}</span>
                          <strong>${escapeHtml(pdf.name)}</strong>
                          <span class="brand-subtitle" style="margin-left:6px;">(${pdf.size_mb} MB)</span>
                          ${renderBatchChipsHtml(pdf.dbItem)}
                        </div>
                        <div style="display:flex; gap:6px; flex-wrap:wrap;">
                          <button type="button" class="btn btn-sm" data-adm-gen-pdf="${escapeHtml(pdf.rel_path)}" data-adm-gen-title="${escapeHtml(`${fld.folder} — Part ${pdf.part}: ${pdf.name}`)}">${ADM_ICONS.file} পড়ুন</button>
                          <a class="btn btn-sm" href="/api/syllabus-pdf?path=${encodeURIComponent(pdf.rel_path)}${tokQ}" target="_blank" rel="noopener">নতুন ট্যাবে</a>
                          <button type="button" class="btn btn-sm ${locked ? "btn-primary" : ""}" data-adm-item-lock="${pdf.dbItem.id}" data-adm-next-lock="${locked ? 0 : 1}">${locked ? `${ADM_ICONS.unlock} আনলক` : `${ADM_ICONS.lock} লক`}</button>
                          <button type="button" class="btn btn-sm" data-del-syl="${pdf.dbItem.id}">${ADM_ICONS.trash} মুছুন</button>
                        </div>
                      </div>
                    `;
                  }).join("")}
                </div>
              </details>
            `;
          }).join("")
        : `<p class="brand-subtitle">${isBn ? "কোনো ফোল্ডার পাওয়া যায়নি।" : "No folders found."}</p>`;

      genListEl.querySelectorAll("[data-adm-gen-slides]").forEach((btn) => {
        btn.addEventListener("click", () => openAdmGenSlideDeck(Number(btn.dataset.admGenSlides), 0));
      });
      genListEl.querySelectorAll("[data-adm-gen-pdf]").forEach((btn) => {
        btn.addEventListener("click", () => openAdmGenPdfViewer(btn.dataset.admGenPdf, btn.dataset.admGenTitle));
      });
      genListEl.querySelectorAll("[data-adm-folder-lock]").forEach((btn) => {
        btn.addEventListener("click", () =>
          toggleSyllabusLock(
            { division: btn.dataset.admFolderDiv, folder_name: btn.dataset.admFolderName, batch_id: admSelectedBatchId, is_locked: Number(btn.dataset.admFolderLock) },
            Number(btn.dataset.admFolderLock) === 0 ? `${activeBatchName}-এ ফোল্ডার আনলক করা হয়েছে` : `${activeBatchName}-এ ফোল্ডার লক করা হয়েছে`,
          ),
        );
      });
      genListEl.querySelectorAll("[data-adm-folder-del]").forEach((btn) => {
        btn.addEventListener("click", () => deleteSyllabusFolder(btn.dataset.admFolderDel, btn.dataset.admFolderName));
      });
      genListEl.querySelectorAll("[data-adm-item-lock]").forEach((btn) => {
        btn.addEventListener("click", () =>
          toggleSyllabusLock(
            { id: Number(btn.dataset.admItemLock), batch_id: admSelectedBatchId, is_locked: Number(btn.dataset.admNextLock) },
            Number(btn.dataset.admNextLock) === 0 ? `${activeBatchName}-এ আনলক হয়েছে` : `${activeBatchName}-এ লক হয়েছে`,
          ),
        );
      });
      genListEl.querySelectorAll("[data-adm-batch-chip]").forEach((btn) => {
        btn.addEventListener("click", () =>
          toggleSyllabusLock(
            { id: Number(btn.dataset.admBatchChip), batch_id: Number(btn.dataset.admChipBid), is_locked: Number(btn.dataset.admChipNext) },
          ),
        );
      });
      genListEl.querySelectorAll("[data-del-syl]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!window.confirm(isBn ? "এই সিলেবাস আইটেমটি D1 থেকে মুছে ফেলতে চান?" : "Delete this syllabus item?")) return;
          try {
            await api(`/api/admin/syllabus/${btn.dataset.delSyl}`, { method: "DELETE" });
            showToast(isBn ? "সিলেবাস আইটেম মুছে ফেলা হয়েছে" : "Deleted");
            await loadAdminData();
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }

    // Alim Division Panel (mirroring student panel + Per-Batch Lock/Unlock/Delete/Read)
    const alimListEl = $("adm-syl-alim-list");
    if (alimListEl) {
      const parts = Array.isArray(window.ALIM_SYLLABUS_DATA) ? window.ALIM_SYLLABUS_DATA : [];
      const activeParts = parts
        .filter((pt) => admAlimPartFilter === "all" || String(pt.partNo) === String(admAlimPartFilter))
        .map((pt) => {
          const chapters = (pt.chapters || [])
            .map((ch) => ({ ...ch, dbItem: alimDbByKey.get(`${pt.partTitleBn}::${ch.titleBn}`) || null }))
            .filter((ch) => ch.dbItem !== null)
            .filter((ch) => !q || `${pt.partTitleBn} ${ch.titleBn} ${ch.titleEn}`.toLowerCase().includes(q));
          return { ...pt, chapters };
        })
        .filter((pt) => pt.chapters.length > 0);

      alimListEl.innerHTML = activeParts.length
        ? activeParts.map((pt) => {
            const unCount = pt.chapters.filter((ch) => isItemUnlockedForBatch(ch.dbItem, admSelectedBatchId)).length;
            const allUnlocked = unCount === pt.chapters.length;
            return `
              <details class="card card-sm stack-sm" open>
                <summary style="cursor:pointer; font-weight:600; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                  <span style="display:inline-flex; align-items:center; gap:8px;">${ADM_ICONS.book} ${escapeHtml(pt.partTitleBn)}</span>
                  <span style="display:flex; gap:6px; align-items:center;">
                    <span class="pill ${unCount > 0 ? "success" : "warn"}">${unCount > 0 ? `${ADM_ICONS.unlock} ${unCount}/${pt.chapters.length}` : `${ADM_ICONS.lock} ০/${pt.chapters.length}`}</span>
                    <span class="pill">পৃষ্ঠা ${escapeHtml(pt.pageRange)}</span>
                  </span>
                </summary>
                <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px; padding:6px 8px; background:var(--bg-subtle); border-radius:8px;">
                  <button type="button" class="btn btn-sm ${allUnlocked ? "" : "btn-primary"}" data-adm-folder-lock="${allUnlocked ? 1 : 0}" data-adm-folder-div="alim" data-adm-folder-name="${escapeHtml(pt.partTitleBn)}">${allUnlocked ? `${ADM_ICONS.lock} পুরো পর্ব লক (${escapeHtml(activeBatchName)})` : `${ADM_ICONS.unlock} পুরো পর্ব আনলক (${escapeHtml(activeBatchName)})`}</button>
                  <button type="button" class="btn btn-sm" data-adm-folder-del="alim" data-adm-folder-name="${escapeHtml(pt.partTitleBn)}">${ADM_ICONS.trash} পর্ব মুছুন</button>
                </div>
                <div class="grid-2" style="margin-top:10px;">
                  ${pt.chapters.map((ch) => {
                    const locked = !isItemUnlockedForBatch(ch.dbItem, admSelectedBatchId);
                    return `
                      <article class="card card-sm stack-sm" style="border:1px solid var(--border-hairline);">
                        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                          <strong>${ch.serial}. ${escapeHtml(ch.titleBn)}</strong>
                          <span class="pill ${locked ? "warn" : "success"}">${locked ? `${ADM_ICONS.lock} লকড` : `${ADM_ICONS.unlock} আনলকড`}</span>
                        </div>
                        <p class="brand-subtitle" style="margin:0;">পৃষ্ঠা ${escapeHtml(ch.pageRange)} • ${ch.slides.length} টি স্লাইড — ${escapeHtml(ch.slides[0]?.slideTitle || "")}</p>
                        ${renderBatchChipsHtml(ch.dbItem)}
                        <div style="display:flex; gap:6px; flex-wrap:wrap;">
                          <button type="button" class="btn btn-gold btn-sm" data-adm-open-alim="${escapeHtml(ch.id)}">${ADM_ICONS.book} স্লাইড পড়ুন</button>
                          <button type="button" class="btn btn-sm ${locked ? "btn-primary" : ""}" data-adm-item-lock="${ch.dbItem.id}" data-adm-next-lock="${locked ? 0 : 1}">${locked ? `${ADM_ICONS.unlock} আনলক` : `${ADM_ICONS.lock} লক`}</button>
                          <button type="button" class="btn btn-sm" data-del-syl="${ch.dbItem.id}">${ADM_ICONS.trash} মুছুন</button>
                        </div>
                      </article>
                    `;
                  }).join("")}
                </div>
              </details>
            `;
          }).join("")
        : `<p class="brand-subtitle">${isBn ? "কোনো আলেম অধ্যায় পাওয়া যায়নি।" : "No Alim chapters found."}</p>`;

      alimListEl.querySelectorAll("[data-adm-open-alim]").forEach((btn) => {
        btn.addEventListener("click", () => openAdmAlimSlideDeck(btn.dataset.admOpenAlim, 0));
      });
      alimListEl.querySelectorAll("[data-adm-folder-lock]").forEach((btn) => {
        btn.addEventListener("click", () =>
          toggleSyllabusLock(
            { division: btn.dataset.admFolderDiv, folder_name: btn.dataset.admFolderName, batch_id: admSelectedBatchId, is_locked: Number(btn.dataset.admFolderLock) },
            Number(btn.dataset.admFolderLock) === 0 ? `${activeBatchName}-এ পর্ব আনলক হয়েছে` : `${activeBatchName}-এ পর্ব লক হয়েছে`,
          ),
        );
      });
      alimListEl.querySelectorAll("[data-adm-folder-del]").forEach((btn) => {
        btn.addEventListener("click", () => deleteSyllabusFolder(btn.dataset.admFolderDel, btn.dataset.admFolderName));
      });
      alimListEl.querySelectorAll("[data-adm-item-lock]").forEach((btn) => {
        btn.addEventListener("click", () =>
          toggleSyllabusLock(
            { id: Number(btn.dataset.admItemLock), batch_id: admSelectedBatchId, is_locked: Number(btn.dataset.admNextLock) },
            Number(btn.dataset.admNextLock) === 0 ? `${activeBatchName}-এ অধ্যায় আনলক হয়েছে` : `${activeBatchName}-এ অধ্যায় লক হয়েছে`,
          ),
        );
      });
      alimListEl.querySelectorAll("[data-adm-batch-chip]").forEach((btn) => {
        btn.addEventListener("click", () =>
          toggleSyllabusLock(
            { id: Number(btn.dataset.admBatchChip), batch_id: Number(btn.dataset.admChipBid), is_locked: Number(btn.dataset.admChipNext) },
          ),
        );
      });
      alimListEl.querySelectorAll("[data-del-syl]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!window.confirm(isBn ? "এই অধ্যায়টি D1 থেকে মুছে ফেলতে চান?" : "Delete this chapter?")) return;
          try {
            await api(`/api/admin/syllabus/${btn.dataset.delSyl}`, { method: "DELETE" });
            showToast(isBn ? "মুছে ফেলা হয়েছে" : "Deleted");
            await loadAdminData();
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }

    // Custom admin-added D1 items (not in built-in catalog)
    const customBox = $("adm-syl-custom-list");
    if (customBox) {
      const builtInPaths = new Set((Array.isArray(window.GENERAL_SYLLABUS_DATA) ? window.GENERAL_SYLLABUS_DATA : []).flatMap((f) => (f.pdfs || []).map((p) => p.rel_path)));
      const builtInAlim = new Set((Array.isArray(window.ALIM_SYLLABUS_DATA) ? window.ALIM_SYLLABUS_DATA : []).flatMap((pt) => (pt.chapters || []).map((ch) => `${pt.partTitleBn}::${ch.titleBn}`)));
      const extraItems = items.filter((it) => {
        if (it.division === "general" && it.pdf_path && builtInPaths.has(it.pdf_path)) return false;
        if (it.division === "alim" && builtInAlim.has(`${it.folder_name}::${it.title_bn}`)) return false;
        return true;
      });
      if (extraItems.length === 0) {
        customBox.innerHTML = `<p class="brand-subtitle">${isBn ? "অতিরিক্ত কোনো কাস্টম আইটেম এখনো যোগ করা হয়নি।" : "No custom syllabus items added yet."}</p>`;
      } else {
        customBox.innerHTML = extraItems.map((it) => {
          const locked = Number(it.is_locked) !== 0;
          return `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 10px; border:1px solid var(--border-hairline); border-radius:8px;">
              <div>
                <span class="pill ${locked ? "warn" : "success"}">${locked ? `${ADM_ICONS.lock} লকড` : `${ADM_ICONS.unlock} আনলকড`}</span>
                <span class="pill" style="margin-left:4px;">${it.division === "alim" ? (isBn ? "আলেম" : "Alim") : (isBn ? "জেনারেল" : "General")}</span>
                <strong style="margin-left:6px;">${escapeHtml(it.folder_name)} — Part ${it.part_no}: ${escapeHtml(it.title_bn)}</strong>
                ${it.page_range ? `<span class="brand-subtitle"> (${escapeHtml(it.page_range)})</span>` : ""}
              </div>
              <div style="display:flex; gap:6px;">
                <button type="button" class="btn btn-sm ${locked ? "btn-primary" : ""}" data-adm-custom-lock="${it.id}" data-adm-custom-next="${locked ? 0 : 1}">${locked ? `${ADM_ICONS.unlock} আনলক` : `${ADM_ICONS.lock} লক`}</button>
                <button type="button" class="btn btn-sm" data-del-syl="${it.id}">${ADM_ICONS.trash} মুছুন</button>
              </div>
            </div>
          `;
        }).join("");
        customBox.querySelectorAll("[data-adm-custom-lock]").forEach((btn) => {
          btn.addEventListener("click", () =>
            toggleSyllabusLock({ id: Number(btn.dataset.admCustomLock), is_locked: Number(btn.dataset.admCustomNext) }),
          );
        });
        customBox.querySelectorAll("[data-del-syl]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            try {
              await api(`/api/admin/syllabus/${btn.dataset.delSyl}`, { method: "DELETE" });
              showToast(isBn ? "সিলেবাস আইটেম মুছে ফেলা হয়েছে" : "Deleted");
              await loadAdminData();
            } catch (err) {
              showToast(err.message);
            }
          });
        });
      }
    }
  }

  function switchTab(tabName) {
    ["overview", "students", "resources", "divisions", "qa"].forEach((name) => {
      const el = $(`apanel-${name}`);
      if (el) el.classList.toggle("hidden", name !== tabName);
      document.querySelectorAll(`[data-atab="${name}"]`).forEach((b) => {
        const active = name === tabName;
        b.classList.toggle("active", active);
        if (b.getAttribute("role") === "tab") {
          b.setAttribute("aria-selected", active ? "true" : "false");
        }
      });
    });
    if (window.innerWidth <= 760) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function bindEvents() {
    const bn = () => state.lang === "bn";

    $("lang-toggle").addEventListener("click", () => {
      state.lang = state.lang === "bn" ? "en" : "bn";
      applyLanguage();
      closeAdmMobileMenu();
    });
    $("theme-toggle").addEventListener("click", () => {
      state.theme = state.theme === "dark" ? "light" : "dark";
      const isBn = bn();
      if ($("lbl-adm-create-user")) $("lbl-adm-create-user").textContent = isBn ? "নতুন অ্যাডমিন / স্কলার / শিক্ষার্থী যোগ করুন" : "Add New Admin / Scholar / Student";
      if ($("lbl-cu-name")) $("lbl-cu-name").textContent = isBn ? "পূর্ণ নাম" : "Full Name";
      if ($("lbl-cu-contact")) $("lbl-cu-contact").textContent = isBn ? "জিমেইল / মোবাইল নম্বর" : "Gmail / Mobile";
      if ($("lbl-cu-pw")) $("lbl-cu-pw").textContent = isBn ? "পাসওয়ার্ড (কমপক্ষে ৪ অক্ষর)" : "Password (min 4 chars)";
      if ($("lbl-cu-role")) $("lbl-cu-role").textContent = isBn ? "ভূমিকা (Role)" : "Role";
      if ($("lbl-cu-batch")) $("lbl-cu-batch").textContent = isBn ? "ব্যাচ" : "Batch";
      if ($("lbl-cu-roll")) $("lbl-cu-roll").textContent = isBn ? "আইডি / রোল" : "ID / Roll";
      if ($("btn-cu-submit")) $("btn-cu-submit").textContent = isBn ? "নতুন অ্যাকাউন্ট তৈরি করুন" : "Create Account";

      applyTheme(true);
      closeAdmMobileMenu();
    });
    if ($("adm-mobile-theme-btn")) {
      $("adm-mobile-theme-btn").addEventListener("click", () => {
        state.theme = state.theme === "dark" ? "light" : "dark";
        applyTheme(true);
      });
    }
    if ($("adm-mobile-menu-btn") && $("adm-topbar-actions")) {
      $("adm-mobile-menu-btn").addEventListener("click", (e) => {
        e.stopPropagation();
        const open = $("adm-topbar-actions").classList.toggle("menu-open");
        $("adm-mobile-menu-btn").setAttribute("aria-expanded", String(open));
      });
      document.addEventListener("click", (e) => {
        if (
          $("adm-topbar-actions").classList.contains("menu-open") &&
          !$("adm-topbar-actions").contains(e.target) &&
          !$("adm-mobile-menu-btn").contains(e.target)
        ) {
          closeAdmMobileMenu();
        }
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closeAdmMobileMenu();
      });
    }
    document.querySelectorAll("[data-atab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.atab));
    });
    if ($("btn-adm-copy-portal")) {
      $("btn-adm-copy-portal").addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText("https://daily-muhasaba.pages.dev/");
          showToast(bn() ? "পোর্টাল লিংক কপি হয়েছে!" : "Portal URL copied!");
        } catch (e) {
          showToast("https://daily-muhasaba.pages.dev/");
        }
      });
    }
    if ($("btn-adm-copy-wa")) {
      $("btn-adm-copy-wa").addEventListener("click", async () => {
        const msg = bn()
          ? "আসসালামু আলাইকুম! Daily Muhasaba ওয়েব অ্যাপে যুক্ত হয়ে আপনার প্রতিদিনের সালাত ও আমল হিসাব রাখুন:\nhttps://daily-muhasaba.pages.dev/"
          : "Assalamu Alaikum! Join Daily Muhasaba to track your daily prayers & deeds:\nhttps://daily-muhasaba.pages.dev/";
        try {
          await navigator.clipboard.writeText(msg);
          showToast(bn() ? "WhatsApp আমন্ত্রণ মেসেজ কপি হয়েছে!" : "WhatsApp invite copied!");
        } catch (e) {
          showToast(msg);
        }
      });
    }
    if ($("btn-adm-toggle-qr") && $("adm-qr-panel")) {
      $("btn-adm-toggle-qr").addEventListener("click", () => {
        $("adm-qr-panel").classList.toggle("hidden");
      });
    }
    if ($("btn-adm-approve-all")) {
      $("btn-adm-approve-all").addEventListener("click", async () => {
        const pending = state.students.filter((st) => st.approval_status === "pending" && st.role === "student");
        if (!pending.length) return;
        try {
          await Promise.all(
            pending.map((st) =>
              api(`/api/admin/students/${st.id}/approval`, {
                method: "POST",
                body: { status: "approved" },
              })
            )
          );
          showToast(bn() ? `${pending.length} জন শিক্ষার্থীকে অনুমোদন দেওয়া হয়েছে!` : `Approved ${pending.length} students!`);
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    }
    document.querySelectorAll("[data-toggle-adm-pw]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const inp = $(btn.dataset.toggleAdmPw);
        if (!inp) return;
        const show = inp.type === "password";
        inp.type = show ? "text" : "password";
        btn.innerHTML = show ? ADM_ICONS.eyeOff : ADM_ICONS.eye;
        btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      });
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
          throw new Error(bn() ? "শুধুমাত্র অ্যাডমিন বা স্কলার প্রবেশ করতে পারবেন।" : "Admin or Scholar role required.");
        }
        state.token = res.token;
        localStorage.setItem("ft_admin_token", state.token);
        await loadAdminData(true);
      } catch (err) {
        $("admin-login-err").textContent = err.message;
        $("admin-login-err").classList.remove("hidden");
      }
    });

    $("admin-logout-btn").addEventListener("click", async () => {
      closeAdmMobileMenu();
      try {
        await api("/api/auth/logout", { method: "POST" });
      } catch (e) {}
      state.token = "";
      state.user = null;
      state.pendingAvatarUrl = undefined;
      state.batchSummaryData = null;
      state.selectedStudentDetail = null;
      state.notices = [];
      localStorage.removeItem("ft_admin_token");
      document.documentElement.classList.remove("ft-adm-has-token");
      if ($("student-inspector")) $("student-inspector").classList.add("hidden");
      if ($("batch-summary-wrap")) $("batch-summary-wrap").innerHTML = "";
      if ($("batch-summary-meta")) $("batch-summary-meta").textContent = "";
      $("admin-login-view").classList.remove("hidden");
      $("admin-app-view").classList.add("hidden");
      if ($("adm-mobile-nav")) $("adm-mobile-nav").classList.add("hidden");
      $("admin-logout-btn").classList.add("hidden");
      $("admin-live-pill").classList.add("hidden");
      if ($("adm-profile-open-btn")) {
        $("adm-profile-open-btn").classList.add("hidden");
        $("adm-profile-open-btn").style.display = "none";
      }
      if ($("adm-profile-modal")) $("adm-profile-modal").classList.add("hidden");
    });

    // Admin Login Forgot Password OTP Flow
    if ($("adm-show-forgot-btn") && $("admin-forgot-form")) {
      $("adm-show-forgot-btn").addEventListener("click", () => {
        $("admin-login-form").classList.add("hidden");
        $("admin-forgot-form").classList.remove("hidden");
        $("adm-forgot-err").classList.add("hidden");
        $("admin-login-ok").classList.add("hidden");
        if ($("admin-contact").value.trim()) {
          $("adm-forgot-contact").value = $("admin-contact").value.trim();
        }
      });
      $("adm-back-login-btn").addEventListener("click", () => {
        $("admin-forgot-form").classList.add("hidden");
        $("admin-login-form").classList.remove("hidden");
      });
      $("adm-send-forgot-otp-btn").addEventListener("click", async () => {
        $("adm-forgot-err").classList.add("hidden");
        $("adm-forgot-otp-showcase").classList.add("hidden");
        const contact = $("adm-forgot-contact").value.trim();
        if (!contact) {
          $("adm-forgot-err").textContent = bn() ? "অ্যাডমিন জিমেইল বা মোবাইল লিখুন।" : "Enter admin email or mobile.";
          $("adm-forgot-err").classList.remove("hidden");
          return;
        }
        try {
          const res = await api("/api/auth/forgot-password/send-otp", { method: "POST", body: { contact } });
          $("adm-forgot-otp-status").textContent = bn() ? res.message_bn : res.message_en;
          $("adm-forgot-otp-showcase").classList.remove("hidden");
          if (res.demo_otp) {
            $("adm-forgot-otp-demo-row").classList.remove("hidden");
            $("adm-forgot-otp-demo-code").textContent = res.demo_otp;
          } else {
            $("adm-forgot-otp-demo-row").classList.add("hidden");
          }
        } catch (err) {
          $("adm-forgot-err").textContent = err.message;
          $("adm-forgot-err").classList.remove("hidden");
        }
      });
      $("adm-fill-forgot-otp-btn").addEventListener("click", () => {
        const code = $("adm-forgot-otp-demo-code").textContent.trim();
        if (code) $("adm-forgot-otp").value = code;
      });
      $("admin-forgot-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        $("adm-forgot-err").classList.add("hidden");
        const contact = $("adm-forgot-contact").value.trim();
        try {
          const res = await api("/api/auth/forgot-password/reset", {
            method: "POST",
            body: {
              contact,
              otp_code: $("adm-forgot-otp").value.trim(),
              new_password: $("adm-forgot-pw").value,
            },
          });
          $("admin-forgot-form").reset();
          $("adm-forgot-otp-showcase").classList.add("hidden");
          $("admin-contact").value = contact;
          $("admin-password").value = "";
          $("admin-forgot-form").classList.add("hidden");
          $("admin-login-form").classList.remove("hidden");
          $("admin-login-ok").textContent = (bn() ? res.message_bn : res.message_en) || (bn() ? "পাসওয়ার্ড আপডেট হয়েছে!" : "Password updated!");
          $("admin-login-ok").classList.remove("hidden");
        } catch (err) {
          $("adm-forgot-err").textContent = err.message;
          $("adm-forgot-err").classList.remove("hidden");
        }
      });
    }

    // Admin Profile Modal Flow
    if ($("adm-profile-open-btn") && $("adm-profile-modal")) {
      $("adm-profile-open-btn").addEventListener("click", () => {
        state.pendingAvatarUrl = state.user?.avatar_url || "";
        renderAdminProfileUI();
        $("adm-profile-modal").classList.remove("hidden");
      });
      $("adm-close-profile-modal").addEventListener("click", () => {
        state.pendingAvatarUrl = undefined;
        $("adm-profile-modal").classList.add("hidden");
      });
      $("adm-profile-modal").addEventListener("click", (e) => {
        if (e.target === $("adm-profile-modal")) {
          state.pendingAvatarUrl = undefined;
          $("adm-profile-modal").classList.add("hidden");
        }
      });
      $("adm-prof-photo-input").addEventListener("change", async () => {
        const file = $("adm-prof-photo-input").files && $("adm-prof-photo-input").files[0];
        if (!file) return;
        try {
          state.pendingAvatarUrl = await resizeAdminImageFileToDataUrl(file, 160);
          renderAvatarBox($("adm-prof-preview-circle"), state.pendingAvatarUrl, state.user?.name);
        } catch (err) {
          showToast(err.message);
        }
      });
      $("adm-prof-remove-photo-btn").addEventListener("click", () => {
        state.pendingAvatarUrl = "";
        $("adm-prof-photo-input").value = "";
        renderAvatarBox($("adm-prof-preview-circle"), "", state.user?.name);
      });
      $("adm-profile-save-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          const body = {
            name: $("adm-prof-name").value.trim(),
            roll: $("adm-prof-roll").value.trim(),
          };
          if (state.pendingAvatarUrl !== undefined) {
            body.avatar_url = state.pendingAvatarUrl;
          }
          const res = await api("/api/profile", { method: "POST", body });
          if (res.user) {
            state.user = res.user;
            state.pendingAvatarUrl = undefined;
            renderAdminProfileUI();
          }
          showToast(bn() ? "অ্যাডমিন প্রোফাইল সংরক্ষিত হয়েছে" : "Admin profile saved");
        } catch (err) {
          showToast(err.message);
        }
      });
      $("adm-profile-password-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await api("/api/profile/password", {
            method: "POST",
            body: {
              current_password: $("adm-prof-cur-pw").value,
              new_password: $("adm-prof-new-pw").value,
            },
          });
          $("adm-profile-password-form").reset();
          showToast(bn() ? "পাসওয়ার্ড পরিবর্তন হয়েছে" : "Password updated");
        } catch (err) {
          showToast(err.message);
        }
      });
    }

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
        showToast(bn() ? "নতুন ব্যাচ তৈরি হয়েছে" : "Batch created");
        await loadAdminData();
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btn-db-backup").addEventListener("click", () => {
      downloadAuthenticatedFile("/api/admin/backup", "first_takbir_backup.db");
    });

    $("btn-db-optimize").addEventListener("click", async () => {
      try {
        await api("/api/admin/optimize", { method: "POST", body: {} });
        showToast(bn() ? "ডেটাবেজ অপ্টিমাইজ সম্পন্ন হয়েছে" : "Database optimized");
      } catch (err) {
        showToast(err.message);
      }
    });

    $("filter-batch").addEventListener("change", loadStudents);
    $("search-student").addEventListener("input", loadStudents);
    $("export-batch-csv-btn").addEventListener("click", () => {
      const bid = $("filter-batch").value || "all";
      downloadAuthenticatedFile(`/api/admin/export/csv?batch_id=${encodeURIComponent(bid)}`, "first-takbir-report.csv");
    });
    $("print-admin-btn").addEventListener("click", () => window.print());
    $("close-inspector-btn").addEventListener("click", () => $("student-inspector").classList.add("hidden"));
    $("inspector-month-filter").addEventListener("change", renderStudentInspector);
    if ($("inspector-day-filter")) $("inspector-day-filter").addEventListener("change", renderStudentInspector);

    if ($("admin-create-user-form")) {
      $("admin-create-user-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await api("/api/admin/users", {
            method: "POST",
            body: {
              name: $("cu-name").value.trim(),
              contact: $("cu-contact").value.trim(),
              password: $("cu-password").value,
              role: $("cu-role").value,
              batch_id: $("cu-batch").value,
              roll: $("cu-roll").value.trim(),
            },
          });
          $("admin-create-user-form").reset();
          if ($("cu-roll")) $("cu-roll").value = "ADM-02";
          showToast(bn() ? "নতুন অ্যাকাউন্ট তৈরি হয়েছে" : "Account created");
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    const syncAdminPrayerFields = () => {
      if (!state.selectedStudentDetail) return;
      const day = Number($("adm-p-day").value);
      const waqt = $("adm-p-waqt").value;
      const match = (state.selectedStudentDetail.prayers || []).find(
        (p) => Number(p.day_number) === day && p.waqt === waqt
      );
      if (match) {
        $("adm-p-status").value = match.prayed_status === "alone_ontime" ? "alone" : match.prayed_status;
        $("adm-p-time").value = match.prayed_time || "";
        $("adm-p-desc").value = match.description || "";
        $("adm-p-dua").checked = !!match.dua_after;
        $("adm-p-kalima").checked = !!match.kalima_tasbih;
      }
    };
    $("adm-p-day").addEventListener("change", syncAdminPrayerFields);
    $("adm-p-waqt").addEventListener("change", syncAdminPrayerFields);

    $("send-feedback-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.selectedStudentDetail) return;
      const sid = state.selectedStudentDetail.student.id;
      try {
        await api("/api/admin/feedback", {
          method: "POST",
          body: {
            student_id: sid,
            message: $("fb-message").value.trim(),
          },
        });
        $("fb-message").value = "";
        showToast(bn() ? "ফিডব্যাক পাঠানো হয়েছে" : "Feedback sent");
        await inspectStudent(sid);
      } catch (err) {
        showToast(err.message);
      }
    });

    if ($("admin-reset-pass-form")) {
      $("admin-reset-pass-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!state.selectedStudentDetail) return;
        const sid = state.selectedStudentDetail.student.id;
        const newPassword = $("adm-reset-pw").value.trim();
        try {
          await api(`/api/admin/users/${sid}/reset-password`, {
            method: "POST",
            body: { new_password: newPassword },
          });
          $("adm-reset-pw").value = "";
          showToast(bn() ? "পাসওয়ার্ড রিসেট সম্পন্ন হয়েছে" : "Student password reset successfully");
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    if ($("btn-adm-reset-data")) {
      $("btn-adm-reset-data").addEventListener("click", async () => {
        if (!state.selectedStudentDetail) return;
        const st = state.selectedStudentDetail.student;
        const ok = window.confirm(
          bn()
            ? `${st.name} (রোল: ${st.roll})-এর সকল সালাত, আমল, কুরআন ও কুইজ ডেটা কি শূন্য/রিসেট করতে চান?`
            : `Reset all prayer, checklist, journal, and quiz data for ${st.name}?`
        );
        if (!ok) return;
        try {
          await api(`/api/admin/students/${st.id}/reset-data`, { method: "POST", body: {} });
          showToast(bn() ? "শিক্ষার্থীর ডেটা রিসেট হয়েছে" : "Student data reset");
          await inspectStudent(st.id);
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    if ($("btn-adm-delete-student")) {
      $("btn-adm-delete-student").addEventListener("click", async () => {
        if (!state.selectedStudentDetail) return;
        const st = state.selectedStudentDetail.student;
        const ok = window.confirm(
          bn()
            ? `${st.name} (রোল: ${st.roll}) অ্যাকাউন্টটি সম্পূর্ণভাবে মুছে ফেলতে চান? এটি আর ফিরিয়ে আনা যাবে না!`
            : `Permanently delete student account ${st.name}? This cannot be undone!`
        );
        if (!ok) return;
        try {
          await api(`/api/admin/students/${st.id}`, { method: "DELETE" });
          $("student-inspector").classList.add("hidden");
          state.selectedStudentDetail = null;
          showToast(bn() ? "শিক্ষার্থী অ্যাকাউন্ট মুছে ফেলা হয়েছে" : "Student deleted");
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    }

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
            dua_after: $("adm-p-dua").checked ? 1 : 0,
            kalima_tasbih: $("adm-p-kalima").checked ? 1 : 0,
            description: $("adm-p-desc").value.trim(),
          },
        });
        showToast(bn() ? "সালাত সংশোধিত ও সংরক্ষিত হয়েছে" : "Prayer updated");
        await inspectStudent(sid);
        await loadStudents();
      } catch (err) {
        showToast(err.message);
      }
    });

    if ($("adm-div-subtab-general")) {
      $("adm-div-subtab-general").addEventListener("click", () => { admDivSubtab = "general"; renderAdminDivisions(); });
    }
    if ($("adm-div-subtab-alim")) {
      $("adm-div-subtab-alim").addEventListener("click", () => { admDivSubtab = "alim"; renderAdminDivisions(); });
    }
    if ($("adm-syl-search")) {
      $("adm-syl-search").addEventListener("input", () => renderAdminDivisions());
    }
    if ($("adm-syl-expand-all")) {
      $("adm-syl-expand-all").addEventListener("click", () => {
        const sel = admDivSubtab === "alim" ? "#adm-syl-alim-list details" : "#adm-syl-general-list details";
        document.querySelectorAll(sel).forEach((d) => { d.open = true; });
      });
    }
    if ($("adm-syl-collapse-all")) {
      $("adm-syl-collapse-all").addEventListener("click", () => {
        const sel = admDivSubtab === "alim" ? "#adm-syl-alim-list details" : "#adm-syl-general-list details";
        document.querySelectorAll(sel).forEach((d) => { d.open = false; });
      });
    }
    if ($("adm-syl-batch-select")) {
      $("adm-syl-batch-select").addEventListener("change", () => {
        admSelectedBatchId = Number($("adm-syl-batch-select").value || 0);
        renderAdminDivisions();
      });
    }
    if ($("adm-syl-unlock-all")) {
      $("adm-syl-unlock-all").addEventListener("click", () => {
        const divName = admDivSubtab === "alim" ? "alim" : "general";
        toggleSyllabusLock(
          { all: true, division: divName, batch_id: admSelectedBatchId, is_locked: 0 },
          `${divName === "alim" ? "আলেম" : "জেনারেল"} বিভাগের সব আইটেম নির্বাচিত ব্যাচে আনলক করা হয়েছে`,
        );
      });
    }
    if ($("adm-syl-lock-all")) {
      $("adm-syl-lock-all").addEventListener("click", () => {
        const divName = admDivSubtab === "alim" ? "alim" : "general";
        toggleSyllabusLock(
          { all: true, division: divName, batch_id: admSelectedBatchId, is_locked: 1 },
          `${divName === "alim" ? "আলেম" : "জেনারেল"} বিভাগের সব আইটেম নির্বাচিত ব্যাচে লক করা হয়েছে`,
        );
      });
    }
    document.querySelectorAll("[data-adm-alim-part]").forEach((btn) => {
      btn.addEventListener("click", () => {
        admAlimPartFilter = btn.dataset.admAlimPart || "all";
        document.querySelectorAll("[data-adm-alim-part]").forEach((b) => b.classList.toggle("btn-primary", b === btn));
        renderAdminDivisions();
      });
    });
    if ($("adm-gen-reader-close")) {
      $("adm-gen-reader-close").addEventListener("click", () => $("adm-gen-slide-reader").classList.add("hidden"));
    }
    if ($("adm-gen-reader-prev")) {
      $("adm-gen-reader-prev").addEventListener("click", () => {
        if (admGenReaderFolder && admGenReaderSlideIdx > 0) openAdmGenSlideDeck(admGenReaderFolder.serial, admGenReaderSlideIdx - 1);
      });
    }
    if ($("adm-gen-reader-next")) {
      $("adm-gen-reader-next").addEventListener("click", () => {
        if (admGenReaderFolder && admGenReaderSlideIdx < admGenReaderFolder.slides.length - 1) openAdmGenSlideDeck(admGenReaderFolder.serial, admGenReaderSlideIdx + 1);
      });
    }
    if ($("adm-gen-pdf-viewer-close")) {
      $("adm-gen-pdf-viewer-close").addEventListener("click", () => {
        $("adm-gen-pdf-viewer").classList.add("hidden");
        if ($("adm-gen-pdf-frame")) $("adm-gen-pdf-frame").src = "";
      });
    }
    if ($("adm-alim-reader-close")) {
      $("adm-alim-reader-close").addEventListener("click", () => $("adm-alim-slide-reader").classList.add("hidden"));
    }
    if ($("adm-alim-reader-prev")) {
      $("adm-alim-reader-prev").addEventListener("click", () => {
        if (admAlimReaderChapter && admAlimReaderSlideIdx > 0) openAdmAlimSlideDeck(admAlimReaderChapter.id, admAlimReaderSlideIdx - 1);
      });
    }
    if ($("adm-alim-reader-next")) {
      $("adm-alim-reader-next").addEventListener("click", () => {
        if (admAlimReaderChapter && admAlimReaderSlideIdx < admAlimReaderChapter.slides.length - 1) openAdmAlimSlideDeck(admAlimReaderChapter.id, admAlimReaderSlideIdx + 1);
      });
    }

    if ($("adm-syllabus-form")) {
      $("adm-syllabus-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await api("/api/admin/syllabus", {
            method: "POST",
            body: {
              division: $("adm-syl-division").value,
              folder_name: $("adm-syl-folder").value.trim(),
              part_no: Number($("adm-syl-part").value || 1),
              title_bn: $("adm-syl-title").value.trim(),
              page_range: $("adm-syl-pages").value.trim(),
              summary_bn: $("adm-syl-summary").value.trim(),
              is_locked: $("adm-syl-unlock-now")?.checked ? 0 : 1,
              batch_id: Number($("adm-syl-batch-id")?.value || admSelectedBatchId || 0),
            },
          });
          $("adm-syllabus-form").reset();
          showToast(bn() ? "সিলেবাস আইটেম D1-এ সংরক্ষিত হয়েছে" : "Saved to D1");
          await loadAdminData();
        } catch (err) {
          showToast(err.message);
        }
      });
    }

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
        showToast(bn() ? "পিডিএফ/হাদিস প্রকাশিত হয়েছে" : "Resource published");
        await loadAdminData();
      } catch (err) {
        showToast(err.message);
      }
    });

    const extractPdfText = async (arrayBuf) => {
      try {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
          const doc = await window.pdfjsLib.getDocument({ data: arrayBuf }).promise;
          const pages = Math.min(doc.numPages, 35);
          const chunks = [];
          for (let p = 1; p <= pages; p++) {
            const page = await doc.getPage(p);
            const tc = await page.getTextContent();
            chunks.push(tc.items.map((it) => it.str || "").join(" "));
          }
          const full = chunks.join("\n").replace(/\s+/g, " ").trim();
          if (full.length >= 25) return full;
        }
      } catch (e) {}
      try {
        const txt = new TextDecoder("utf-8", { fatal: false }).decode(arrayBuf.slice(0, 250000));
        return (txt.match(/[A-Za-z0-9\u0980-\u09FF ,.;:'"?!()-]{18,}/g) || [])
          .filter((s) => !/obj|endobj|stream|PDF|FontDescriptor|MediaBox|Filter|FlateDecode/i.test(s))
          .slice(0, 20)
          .join("\n");
      } catch (e) {
        return "";
      }
    };

    const generateQuestionsFor = async (count) => {
      const selId = Number($("quiz-resource-sel").value);
      const targetRes = state.resources.find((r) => r.id === selId) || null;
      const stEl = $("quiz-pdf-parse-status");
      let extractedPdf = "";
      if (targetRes && targetRes.file_name) {
        if (stEl) {
          stEl.textContent = bn() ? "পিডিএফ ফাইল বিশ্লেষণ করে প্রশ্ন তৈরি হচ্ছে..." : "Parsing PDF pages and generating questions...";
          stEl.classList.remove("hidden");
        }
        try {
          const dlRes = await fetch(`${API_BASE}/api/resources/${targetRes.id}/download`, {
            headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
          });
          if (dlRes.ok) {
            const ab = await dlRes.arrayBuffer();
            extractedPdf = await extractPdfText(ab);
          }
        } catch (e) {}
      }
      if (typeof window.buildAutoQuizLines === "function") {
        $("quiz-bulk-text").value = window.buildAutoQuizLines(count, targetRes, extractedPdf);
      }
      if (!$("quiz-title-bn").value.trim() && targetRes) {
        $("quiz-title-bn").value = bn()
          ? `${targetRes.title_bn} — মূল্যায়ন কুইজ (${count} প্রশ্ন)`
          : `${targetRes.title_en || targetRes.title_bn} — Quiz (${count} Qs)`;
      }
      if (stEl) {
        stEl.textContent = extractedPdf
          ? (bn() ? `পিডিএফ থেকে পাঠ্যাংশ সংগ্রহ করে ${count}টি অর্থবহ প্রশ্ন তৈরি হয়েছে।` : `Extracted text from PDF and generated ${count} questions.`)
          : (bn() ? `${count}টি প্রশ্ন তৈরি হয়েছে।` : `Generated ${count} questions.`);
      }
      showToast(bn() ? `${count}টি প্রশ্ন তৈরি করা হয়েছে। "কুইজ সংরক্ষণ করুন" চাপুন।` : `Generated ${count} questions. Click Save Quiz.`);
    };
    $("btn-gen-30").addEventListener("click", () => generateQuestionsFor(30));
    if ($("btn-gen-50")) $("btn-gen-50").addEventListener("click", () => generateQuestionsFor(50));
    if ($("btn-gen-100")) $("btn-gen-100").addEventListener("click", () => generateQuestionsFor(100));

    $("quiz-create-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const rawLines = $("quiz-bulk-text").value
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (!rawLines.length) {
        showToast(bn() ? "সঠিক ফরম্যাটে অন্তত ১টি প্রশ্ন লিখুন" : "Enter at least 1 valid question");
        return;
      }
      const questions = [];
      for (let i = 0; i < rawLines.length; i++) {
        const parts = rawLines[i].split("|").map((p) => p.trim());
        if (parts.length < 6 || !parts[0] || !parts[1] || !parts[2] || !parts[3] || !parts[4]) {
          showToast(
            bn()
              ? `লাইন #${i + 1}: ফরম্যাট ভুল! "প্রশ্ন | অপশন১ | অপশন২ | অপশন৩ | অপশন৪ | ১-৪" দিন।`
              : `Line #${i + 1}: Invalid format! Use "Question | Opt1 | Opt2 | Opt3 | Opt4 | 1-4".`
          );
          return;
        }
        const idxStr = bnToEnDigits(parts[5]);
        if (!/^[1-4]$/.test(idxStr)) {
          showToast(
            bn()
              ? `লাইন #${i + 1}: সঠিক উত্তর নম্বর ১ থেকে ৪-এর মধ্যে হতে হবে ("${parts[5]}" অবৈধ)।`
              : `Line #${i + 1}: Correct option number must be 1-4 (got "${parts[5]}").`
          );
          return;
        }
        const correctIdx = parseInt(idxStr, 10) - 1;
        questions.push({
          question_bn: parts[0],
          question_en: parts[0],
          options: [parts[1], parts[2], parts[3], parts[4]],
          correct_index: correctIdx,
          explanation_bn: parts[6] || "",
          explanation_en: parts[6] || "",
        });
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
        showToast(bn() ? `${res.added_questions}টি প্রশ্ন যুক্ত হয়েছে` : `Added ${res.added_questions} questions`);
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
      const tmpl = templates[$("notice-template").value];
      if (tmpl) {
        $("notice-title").value = tmpl.title;
        $("notice-body").value = tmpl.body;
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
        showToast(bn() ? "নোটিশ পাঠানো হয়েছে" : "Notice sent");
        await loadAdminData(true);
      } catch (err) {
        showToast(err.message);
      }
    });

    if ($("btn-load-summary")) {
      $("btn-load-summary").addEventListener("click", loadBatchSummary);
    }
    if ($("btn-sum-today")) {
      $("btn-sum-today").addEventListener("click", () => {
        const t = todayLocalStr();
        $("sum-start-date").value = t;
        $("sum-end-date").value = t;
        loadBatchSummary();
      });
    }
    if ($("btn-sum-month")) {
      $("btn-sum-month").addEventListener("click", () => {
        const t = todayLocalStr();
        const ym = t.slice(0, 7);
        $("sum-start-date").value = `${ym}-01`;
        $("sum-end-date").value = t;
        loadBatchSummary();
      });
    }
    if ($("btn-print-summary")) {
      $("btn-print-summary").addEventListener("click", () => {
        document.body.classList.add("printing-summary");
        const cleanup = () => document.body.classList.remove("printing-summary");
        window.addEventListener("afterprint", cleanup, { once: true });
        window.print();
        setTimeout(cleanup, 1500);
      });
    }
    if ($("btn-csv-summary")) {
      $("btn-csv-summary").addEventListener("click", () => {
        const d = state.batchSummaryData;
        if (!d || !d.students || !d.students.length) {
          showToast(bn() ? "আগে সামারি লোড করুন" : "Load summary first");
          return;
        }
        const csvCell = (v) => {
          const s = v == null ? "" : String(v);
          const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
          return `"${safe.replace(/"/g, '""')}"`;
        };
        const headers = ["Student", "Roll", "Batch", "Takbir", "Pct(%)", ...(d.items || []).map((it) => `#${it.id}`)];
        const rows = [headers.map(csvCell).join(",")];
        d.students.forEach((st) => {
          rows.push([
            st.name,
            st.roll,
            st.batch_name,
            st.takbir_count,
            st.pct,
            ...(d.items || []).map((it) => (st.checklist_by_item && st.checklist_by_item[String(it.id)]) || 0),
          ].map(csvCell).join(","));
        });
        const blob = new Blob(["\ufeff" + rows.join("\r\n")], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `batch-summary-${d.start_date}_to_${d.end_date}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      });
    }

    if ($("att-session-form")) {
      $("att-session-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          const res = await api("/api/admin/attendance/session", {
            method: "POST",
            body: {
              batch_id: $("att-batch").value,
              session_date: $("att-date").value || todayLocalStr(),
              access_code: $("att-custom-code").value.trim(),
              duration_minutes: Number($("att-duration-min")?.value || 0),
            },
          });
          $("att-custom-code").value = "";
          showToast(bn() ? `হাজিরা পিন চালু: ${res.access_code}` : `Attendance PIN active: ${res.access_code}`);
          await loadAdminAttendance();
        } catch (err) {
          showToast(err.message);
        }
      });
      $("att-batch").addEventListener("change", loadAdminAttendance);
      $("att-date").addEventListener("change", loadAdminAttendance);
      if ($("btn-close-att-session")) {
        $("btn-close-att-session").addEventListener("click", async () => {
          try {
            await api("/api/admin/attendance/session", {
              method: "POST",
              body: {
                batch_id: $("att-batch").value,
                session_date: $("att-date").value || todayLocalStr(),
                mode: "close",
              },
            });
            showToast(bn() ? "ক্লাস সেশন বন্ধ করা হয়েছে (বাইরে থেকে Check-In বন্ধ)" : "Session closed (Strict Mode enabled)");
            await loadAdminAttendance();
          } catch (err) {
            showToast(err.message);
          }
        });
      }
      if ($("btn-auto-att-mode")) {
        $("btn-auto-att-mode").addEventListener("click", async () => {
          try {
            await api("/api/admin/attendance/session", {
              method: "POST",
              body: {
                batch_id: $("att-batch").value,
                session_date: $("att-date").value || todayLocalStr(),
                mode: "auto",
              },
            });
            showToast(bn() ? "স্বয়ংক্রিয় হাজিরা (কোড ছাড়া Check-In) চালু হয়েছে" : "Auto attendance mode activated");
            await loadAdminAttendance();
          } catch (err) {
            showToast(err.message);
          }
        });
      }
    }

    if ($("btn-att-use-my-gps")) {
      $("btn-att-use-my-gps").addEventListener("click", () => {
        if (!navigator.geolocation) {
          showToast(bn() ? "এই ব্রাউজারে GPS সমর্থিত নয়" : "Geolocation not supported");
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if ($("att-policy-lat")) $("att-policy-lat").value = pos.coords.latitude.toFixed(6);
            if ($("att-policy-lng")) $("att-policy-lng").value = pos.coords.longitude.toFixed(6);
            showToast(bn() ? "বর্তমান ক্লাসরুম লোকেশন নেওয়া হয়েছে; এখন 'নিয়ন্ত্রণ সেভ করুন' চাপুন" : "GPS captured; click Save Restrictions");
          },
          () => showToast(bn() ? "লোকেশন অনুমতি পাওয়া যায়নি" : "Location permission denied"),
          { enableHighAccuracy: true, timeout: 10000 },
        );
      });
    }
    if ($("btn-att-clear-gps")) {
      $("btn-att-clear-gps").addEventListener("click", () => {
        if ($("att-policy-lat")) $("att-policy-lat").value = "";
        if ($("att-policy-lng")) $("att-policy-lng").value = "";
        showToast(bn() ? "GPS সীমানা মুছে ফেলা হয়েছে; সেভ করুন" : "GPS cleared; click Save");
      });
    }
    if ($("btn-att-use-my-ip")) {
      $("btn-att-use-my-ip").addEventListener("click", () => {
        const ip = state.attendanceData && state.attendanceData.admin_ip;
        if (ip && $("att-policy-ip")) {
          $("att-policy-ip").value = ip;
          showToast(bn() ? `বর্তমান IP (${ip}) বসানো হয়েছে; সেভ করুন` : `Current IP (${ip}) filled`);
        } else {
          showToast(bn() ? "বর্তমান নেটওয়ার্ক IP পাওয়া যায়নি" : "Could not detect current IP");
        }
      });
    }
    if ($("att-policy-form")) {
      $("att-policy-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          const latVal = ($("att-policy-lat")?.value || "").trim();
          const lngVal = ($("att-policy-lng")?.value || "").trim();
          await api("/api/admin/attendance/policy", {
            method: "POST",
            body: {
              batch_id: $("att-batch")?.value || "all",
              require_active_session: Boolean($("att-policy-strict")?.checked),
              require_device_lock: Boolean($("att-policy-device")?.checked),
              center_lat: latVal === "" ? null : Number(latVal),
              center_lng: lngVal === "" ? null : Number(lngVal),
              radius_m: Number($("att-policy-radius")?.value || 50),
              allowed_ip: ($("att-policy-ip")?.value || "").trim(),
            },
          });
          showToast(bn() ? "ক্লাসরুম লোকেশন ও ডিভাইস নিয়ন্ত্রণ সেভ হয়েছে" : "Classroom restrictions saved");
          await loadAdminAttendance();
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    if ($("btn-adm-reset-device")) {
      $("btn-adm-reset-device").addEventListener("click", async () => {
        if (!state.selectedStudentDetail) return;
        const sid = state.selectedStudentDetail.student.id;
        try {
          await api(`/api/admin/students/${sid}/reset-device`, { method: "POST", body: {} });
          showToast(bn() ? "শিক্ষার্থীর ডিভাইস লক রিসেট হয়েছে" : "Student device lock reset");
          await openStudentInspector(sid);
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    if ($("res-file")) {
      $("res-file").addEventListener("change", async () => {
        const f = $("res-file").files && $("res-file").files[0];
        if (!f || $("res-content").value.trim()) return;
        try {
          const buf = await f.arrayBuffer();
          const parsed = await extractPdfText(buf);
          if (parsed && !$("res-content").value.trim()) {
            $("res-content").value = parsed.slice(0, 2500);
          }
        } catch (e) {}
      });
    }
  }

  async function init() {
    bindEvents();
    applyLanguage();
    if (state.token) {
      try {
        await loadAdminData(true);
      } catch (e) {
        if (e && e.status === 401) {
          localStorage.removeItem("ft_admin_token");
          document.documentElement.classList.remove("ft-adm-has-token");
          state.token = "";
        } else {
          document.documentElement.classList.remove("ft-adm-has-token");
          showToast(state.lang === "bn" ? "সার্ভারের সাথে সংযোগ পাওয়া যায়নি (অফলাইন)" : "Server unreachable (offline)");
        }
      }
    } else {
      document.documentElement.classList.remove("ft-adm-has-token");
    }
    setInterval(() => {
      if (state.token && document.visibilityState === "visible") {
        loadAdminData().catch((err) => {
          if (err && err.status === 401) {
            state.token = "";
            state.user = null;
            state.pendingAvatarUrl = undefined;
            state.batchSummaryData = null;
            state.selectedStudentDetail = null;
            state.notices = [];
            localStorage.removeItem("ft_admin_token");
            if ($("student-inspector")) $("student-inspector").classList.add("hidden");
            if ($("batch-summary-wrap")) $("batch-summary-wrap").innerHTML = "";
            if ($("batch-summary-meta")) $("batch-summary-meta").textContent = "";
            $("admin-login-view").classList.remove("hidden");
            $("admin-app-view").classList.add("hidden");
            $("admin-logout-btn").classList.add("hidden");
            $("admin-live-pill").classList.add("hidden");
            if ($("adm-profile-open-btn")) {
              $("adm-profile-open-btn").classList.add("hidden");
              $("adm-profile-open-btn").style.display = "none";
            }
            if ($("adm-profile-modal")) $("adm-profile-modal").classList.add("hidden");
          }
        });
      }
    }, 10000);
  }

  init();
})();
