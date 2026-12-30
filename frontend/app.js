(function () {
  "use strict";

  const API_BASE =
    window.location.protocol === "file:"
      ? "http://localhost:8000"
      : "";

  function loadStoredGoals() {
    try {
      const g = JSON.parse(localStorage.getItem("ft_personal_goals") || "null");
      if (g && typeof g === "object") {
        return {
          dailyTakbir: Math.min(5, Math.max(1, Number(g.dailyTakbir) || 5)),
          quranPages: Math.max(0, Number(g.quranPages) || 4),
          targetPct: Math.min(100, Math.max(10, Number(g.targetPct) || 80)),
        };
      }
    } catch (e) {}
    return { dailyTakbir: 5, quranPages: 4, targetPct: 80 };
  }

  const state = {
    lang: localStorage.getItem("ft_lang") || "bn",
    theme: localStorage.getItem("ft_theme") || "light",
    token: localStorage.getItem("ft_token") || "",
    user: null,
    batches: [],
    selectedDay40: 1,
    selectedMonth: 1,
    selectedDay30: 1,
    checklistViewMode: "slide", // 'slide' | 'grid'
    currentSlideIdx: 0,
    prayerLogs: [],
    prayerStats: { streak: 0, total_takbir: 0, max_takbir: 200 },
    checklistItems: [],
    checklistLogs: [],
    checklistDrafts: {},
    extras: [],
    duas: [],
    pendingAvatarUrl: undefined,
    resources: [],
    notices: [],
    feedback: [],
    qa: [],
    leaderboard: [],
    activeQuiz: null,
    quizAnswers: {},
    prayerDrafts: {},
    surahCache: (() => {
      try {
        return JSON.parse(localStorage.getItem("ft_surah_cache_v1") || "{}");
      } catch (e) {
        return {};
      }
    })(),
    quranMode: "surah",
    attendance: null,
    attendanceSessionActive: false,
    attendanceSessionExpiresAt: "",
    attendancePolicy: {
      require_active_session: false,
      require_device_lock: true,
      location_required: false,
      radius_m: 150,
      ip_required: false,
    },
    zakatLive: null,
    personalGoals: loadStoredGoals(),
    deferredInstallPrompt: null,
    offlineQueue: JSON.parse(localStorage.getItem("ft_offline_queue") || "[]"),
  };

  let checklistSyncTimers = {};
  let activeQuranAudio = null;
  let activeAudioCancel = null;
  let quranPlayAllAbort = false;
  let audioSessionSeq = 0;
  let nisabManuallyEdited = false;

  const $ = (id) => document.getElementById(id);
  const t = (key) => (window.APP_I18N[state.lang] && window.APP_I18N[state.lang][key]) || key;

  function showToast(msg) {
    const el = $("toast-el");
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

  function csvSafe(val) {
    const s = val == null ? "" : String(val);
    if (s && /^[=+\-@\t\r]/.test(s)) return "'" + s;
    return s;
  }

  function localTodayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function getDateForOffset(dayOffsetZeroBased) {
    const baseStr = state.user?.start_date || localTodayStr();
    const parts = baseStr.split("-").map(Number);
    const dt = new Date(parts[0] || new Date().getFullYear(), (parts[1] || 1) - 1, parts[2] || 1);
    dt.setDate(dt.getDate() + dayOffsetZeroBased);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, "0");
    const day = String(dt.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function selectedPrayerDate() {
    return getDateForOffset(state.selectedDay40 - 1);
  }

  function selectedChecklistDate() {
    return getDateForOffset((state.selectedMonth - 1) * 30 + (state.selectedDay30 - 1));
  }

  function saveOfflineCache() {
    if (!state.user) return;
    try {
      const payload = {
        user: state.user,
        prayerLogs: state.prayerLogs,
        prayerStats: state.prayerStats,
        checklistItems: state.checklistItems,
        checklistLogs: state.checklistLogs,
        extras: state.extras,
        duas: state.duas,
        resources: state.resources,
        notices: state.notices,
        feedback: state.feedback,
        qa: state.qa,
        leaderboard: state.leaderboard,
      };
      localStorage.setItem("ft_offline_cache", JSON.stringify(payload));
    } catch (e) {}
  }

  function hydrateStateFromCache(cached) {
    state.user = cached.user;
    state.prayerLogs = cached.prayerLogs || [];
    state.prayerStats = cached.prayerStats || { streak: 0, total_takbir: 0 };
    state.checklistItems = cached.checklistItems || [];
    state.checklistLogs = cached.checklistLogs || [];
    state.extras = cached.extras || [];
    state.duas = cached.duas || [];
    state.resources = cached.resources || [];
    state.notices = cached.notices || [];
    state.feedback = cached.feedback || [];
    state.qa = cached.qa || [];
    state.leaderboard = cached.leaderboard || [];

    const offset = computeDayOffset(state.user.start_date);
    const clampedOffset120 = Math.min(120, Math.max(1, offset));
    state.selectedDay40 = Math.min(40, Math.max(1, offset));
    state.selectedMonth = Math.floor((clampedOffset120 - 1) / 30) + 1;
    state.selectedDay30 = ((clampedOffset120 - 1) % 30) + 1;

    $("auth-view").classList.add("hidden");
    $("app-view").classList.remove("hidden");
    $("mobile-nav").classList.remove("hidden");
    $("logout-btn").classList.remove("hidden");
    if ($("profile-open-btn")) {
      $("profile-open-btn").classList.remove("hidden");
      $("profile-open-btn").style.display = "inline-flex";
    }
    renderAll();
  }

  function getCategoryMeta(cat) {
    const map = {
      intent: { bn: "নিয়ত", en: "Intention", svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 8v4l3 3"/></svg>` },
      dhikr: { bn: "যিকির ও দোয়া", en: "Adhkar", svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>` },
      tasbih: { bn: "তাসবিহ (১০০x)", en: "Tasbih", svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M9 12h6"/><path d="M12 9v6"/></svg>` },
      salah: { bn: "সালাত ও মসজিদ", en: "Salah", svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>` },
      nafl: { bn: "নফল সালাত", en: "Nafl Salah", svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15 9 22 9 16.5 14 18.5 21 12 17 5.5 21 7.5 14 2 9 9 9 12 2"/></svg>` },
      quran: { bn: "কুরআন তিলাওয়াত", en: "Qur'an", svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>` },
      fasting: { bn: "সিয়াম / রোজা", en: "Fasting", svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4"/><path d="M12 18v4"/><path d="M4.93 4.93l2.83 2.83"/><path d="M16.24 16.24l2.83 2.83"/></svg>` },
      sunnah: { bn: "দৈনিক সুন্নত", en: "Sunnah", svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>` },
      akhlaq: { bn: "আখলাক ও চরিত্র", en: "Character", svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>` },
      heart: { bn: "আত্মশুদ্ধি", en: "Heart", svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>` },
    };
    return map[cat] || map.sunnah;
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
      const msg = state.lang === "bn" ? data.error_bn || data.error : data.error;
      const err = new Error(msg || "Request failed");
      err.status = res.status;
      err.isNetworkError = false;
      throw err;
    }
    return data;
  }

  const UI_ICONS = {
    lock: `<svg class="inline-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    folder: `<svg class="inline-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
    slides: `<svg class="inline-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
    clock: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
    pin: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>`,
    wifi: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>`,
    device: `<svg class="inline-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
  };

  function centerActiveDayInStrip(stripEl) {
    if (!stripEl) return;
    const act = stripEl.querySelector(".day-btn.active");
    if (!act) return;
    requestAnimationFrame(() => {
      stripEl.scrollLeft = Math.max(0, act.offsetLeft - stripEl.clientWidth / 2 + act.clientWidth / 2);
    });
  }

  function setTabText(id, label) {
    const btn = $(id);
    if (!btn) return;
    const span = btn.querySelector(".tab-label");
    if (span) span.textContent = label;
    else btn.textContent = label;
  }

  function isStandalonePwa() {
    return (
      (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true
    );
  }

  function updatePwaInstallVisibility() {
    const btn = $("install-app-btn");
    const footStatus = $("footer-pwa-status");
    const standalone = isStandalonePwa();
    if (btn) btn.classList.toggle("hidden", standalone);
    if (footStatus) {
      const bn = state.lang === "bn";
      footStatus.textContent = standalone
        ? (bn ? "ইনস্টলকৃত অ্যাপ (PWA)" : "Installed PWA")
        : (bn ? "অফলাইন-রেডি ওয়েব অ্যাপ" : "Offline-Ready Web App");
    }
  }

  function closeMobileMenu() {
    const actions = $("topbar-actions");
    const menuBtn = $("mobile-menu-btn");
    if (actions) actions.classList.remove("menu-open");
    if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
  }

  function updateSyncPill() {
    const pill = $("sync-pill");
    const pillTxt = $("sync-pill-text");
    const mPill = $("mobile-sync-pill");
    const mTxt = $("mobile-sync-text");
    const offlineBanner = $("offline-banner");
    const offlineText = $("offline-banner-text");
    const bn = state.lang === "bn";
    const isOfflineOrQueued = !navigator.onLine || state.offlineQueue.length > 0;
    const label = isOfflineOrQueued
      ? `${t("offline")}${state.offlineQueue.length ? ` (${state.offlineQueue.length})` : ""}`
      : t("online");

    if (pill) pill.className = isOfflineOrQueued ? "pill warn" : "pill success";
    if (pillTxt) pillTxt.textContent = label;
    else if (pill) pill.textContent = label;

    if (mPill) mPill.className = isOfflineOrQueued ? "pill warn" : "pill success";
    if (mTxt) {
      mTxt.textContent = !navigator.onLine
        ? (bn ? "অফলাইন" : "Offline")
        : state.offlineQueue.length > 0
        ? `${bn ? "সিঙ্ক" : "Sync"} (${state.offlineQueue.length})`
        : (bn ? "অনলাইন" : "Online");
    }

    if (offlineBanner) {
      offlineBanner.classList.toggle("hidden", navigator.onLine && state.offlineQueue.length === 0);
      if (offlineText) {
        offlineText.textContent = !navigator.onLine
          ? (bn ? "আপনি এখন অফলাইনে আছেন — পরিবর্তনগুলো সংরক্ষিত থাকছে, নেট পেলেই সিঙ্ক হবে।" : "You are offline — changes are queued locally and will sync when back online.")
          : (bn ? `${state.offlineQueue.length}টি অফলাইন পরিবর্তন সিঙ্ক হচ্ছে...` : `Syncing ${state.offlineQueue.length} queued offline change(s)...`);
      }
    }
  }

  async function saveWithOfflineFallback(path, payload) {
    try {
      await api(path, { method: "POST", body: payload });
      showToast(t("savedMsg"));
      saveOfflineCache();
      return { ok: true, offline: false };
    } catch (err) {
      if (err.isNetworkError || err.status === 0 || !navigator.onLine) {
        state.offlineQueue.push({ path, payload, ts: Date.now() });
        localStorage.setItem("ft_offline_queue", JSON.stringify(state.offlineQueue));
        saveOfflineCache();
        updateSyncPill();
        showToast(t("queuedOfflineMsg"));
        return { ok: false, offline: true };
      }
      showToast(err.message);
      return { ok: false, offline: false };
    }
  }

  async function flushOfflineQueue() {
    if (!navigator.onLine || !state.token || state.offlineQueue.length === 0) {
      updateSyncPill();
      return;
    }
    const batch = state.offlineQueue.slice();
    const remaining = [];
    for (const item of batch) {
      try {
        await api(item.path, { method: "POST", body: item.payload });
      } catch (e) {
        if (e && e.status && e.status >= 400 && e.status < 500) {
          // Drop permanently invalid/locked queued request so it doesn't block queue forever
          continue;
        }
        remaining.push(item);
      }
    }
    const newlyAdded = state.offlineQueue.slice(batch.length);
    state.offlineQueue = remaining.concat(newlyAdded);
    localStorage.setItem("ft_offline_queue", JSON.stringify(state.offlineQueue));
    updateSyncPill();
    if (state.offlineQueue.length === 0) {
      await loadAllData();
      showToast(t("online"));
    }
  }

  function applyTheme(animateSnap = false) {
    if (animateSnap) {
      document.documentElement.classList.add("theme-switching");
    }
    document.documentElement.setAttribute("data-theme", state.theme);
    const isDark = state.theme === "dark";
    $("theme-toggle").textContent = isDark ? t("lightMode") : t("darkMode");
    const tc = $("theme-color-meta");
    if (tc) tc.setAttribute("content", isDark ? "#0d1412" : "#0f6b4e");
    const mBtn = $("mobile-theme-btn");
    if (mBtn) {
      mBtn.setAttribute("aria-pressed", String(isDark));
      mBtn.setAttribute("aria-label", isDark ? t("lightMode") : t("darkMode"));
      mBtn.innerHTML = isDark
        ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`
        : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
    }
    localStorage.setItem("ft_theme", state.theme);
    if (animateSnap) {
      requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove("theme-switching")));
    }
  }

  function populateQuranSurahSelect() {
    const sel = $("quran-surah-select");
    if (!sel) return;
    const prevVal = sel.value || "1";
    const list = window.QURAN_114_SURAHS || [[1, "আল-ফাতিহা", "Al-Fatihah", 7]];
    sel.innerHTML = list
      .map((s) => `<option value="${s[0]}">${s[0]}. ${state.lang === "bn" ? s[1] : s[2]} (${s[3]})</option>`)
      .join("");
    sel.value = prevVal;
  }

  function applyLanguage() {
    document.documentElement.lang = state.lang;
    localStorage.setItem("ft_lang", state.lang);
    const bn = state.lang === "bn";
    if ($("lang-toggle")) $("lang-toggle").textContent = bn ? "বাংলা ✓ | English" : "English ✓ | বাংলা";
    if ($("lbl-auth-sec-pill")) $("lbl-auth-sec-pill").textContent = bn ? "নিরাপদ ও যাচাইকৃত অ্যাকাউন্ট" : "Verified & Protected Access";
    if ($("lbl-auth-sec-sub")) $("lbl-auth-sec-sub").textContent = bn ? "৪০ দিন তাকবীরে উলা ও মুহাসাবা" : "40-Day Takbir & Daily Muhasaba";
    $("brand-title").textContent = t("brandTitle");
    $("brand-sub").textContent = t("brandSub");
    if ($("institute-name")) $("institute-name").textContent = t("instituteName");
    if ($("institute-tagline")) $("institute-tagline").textContent = t("instituteTagline");
    $("install-app-btn").textContent = t("installApp");
    $("install-modal-title").textContent = t("installHelpTitle");
    $("install-modal-body").textContent = t("installHelpBody");
    $("logout-btn").textContent = t("logout");
    if ($("profile-modal-title")) $("profile-modal-title").textContent = t("profileModalTitle");
    if ($("lbl-prof-photo")) $("lbl-prof-photo").textContent = t("profPhotoLabel");
    if ($("prof-remove-photo-btn")) $("prof-remove-photo-btn").textContent = t("profRemovePhoto");
    if ($("lbl-prof-name")) $("lbl-prof-name").textContent = t("profNameLabel");
    if ($("lbl-prof-roll")) $("lbl-prof-roll").textContent = t("profRollLabel");
    if ($("btn-prof-save")) $("btn-prof-save").textContent = t("profSaveBtn");
    if ($("lbl-prof-pw-heading")) $("lbl-prof-pw-heading").textContent = t("profPwHeading");
    if ($("lbl-prof-cur-pw")) $("lbl-prof-cur-pw").textContent = t("profCurPwLabel");
    if ($("lbl-prof-new-pw")) $("lbl-prof-new-pw").textContent = t("profNewPwLabel");
    if ($("btn-prof-pw-save")) $("btn-prof-pw-save").textContent = t("profPwSaveBtn");
    if ($("refresh-library-btn")) $("refresh-library-btn").textContent = t("syncLibraryBtn");
    if ($("more-view-all-btn")) $("more-view-all-btn").textContent = bn ? "সব দেখুন" : "View All";
    if ($("more-view-study-btn")) $("more-view-study-btn").textContent = bn ? "দোয়া, পিডিএফ ও কুইজ" : "Duas, PDFs & Quizzes";
    if ($("more-view-kitab-btn")) $("more-view-kitab-btn").textContent = bn ? "কিতাব (ইসলামিক বই)" : "Kitab Library";
    if ($("more-view-forum-btn")) $("more-view-forum-btn").textContent = bn ? "ফোরাম, র‍্যাংক ও সেটিংস" : "Forum, Rank & Settings";
    if ($("lbl-kitab-title")) $("lbl-kitab-title").textContent = bn ? "কিতাব লাইব্রেরি (অ্যাপের ভেতরেই সরাসরি পড়ুন)" : "Islamic Kitab Library (Built-In Reader)";
    if ($("lbl-kitab-sub")) $("lbl-kitab-sub").textContent = bn ? "ঘুমের আগের দোয়া ও যিকির, শায়খ মতিউর রহমান মাদানীর দারস, আর-রাহীকুল মাখতূম, আত-তিব্বুন নববী ও জনপ্রিয় বাংলা কিতাব" : "Sleep Duas, Shaykh Matiur Rahman Madani Dars, Ar-Raheequl Makhtum, At-Tibbun Nabawi & Classics";
    if ($("kitab-search-input")) $("kitab-search-input").placeholder = bn ? "বই বা লেখকের নাম খুঁজুন (যেমন: রাহীকুল, তিব্বুন, হিসনুল, মাদানী)..." : "Search books or authors...";
    if ($("lbl-quizzes-section")) $("lbl-quizzes-section").textContent = t("quizzesSectionTitle");
    if ($("lbl-class-att-title")) $("lbl-class-att-title").textContent = t("classAttTitle");
    if ($("btn-att-checkin")) $("btn-att-checkin").textContent = t("attCheckInBtn");
    if ($("btn-att-checkout")) $("btn-att-checkout").textContent = t("attCheckOutBtn");
    if ($("att-access-code")) $("att-access-code").placeholder = t("attCodePlaceholder");
    if ($("qmode-surah-btn")) $("qmode-surah-btn").textContent = t("qmodeSurah");
    if ($("qmode-ampara-btn")) $("qmode-ampara-btn").textContent = t("qmodeAmpara");
    if ($("qmode-qaida-btn")) $("qmode-qaida-btn").textContent = t("qmodeQaida");
    if ($("quran-play-surah-btn")) $("quran-play-surah-btn").textContent = t("playSurahAudio");
    if ($("quran-stop-audio-btn")) $("quran-stop-audio-btn").textContent = t("stopAudioBtn");
    if ($("duas-stop-audio-btn")) $("duas-stop-audio-btn").textContent = t("stopAudioBtn");
    $("show-login-btn").textContent = t("loginTab");
    $("show-register-btn").textContent = t("registerTab");
    $("lbl-login-contact").textContent = t("contactLabel");
    $("lbl-login-password").textContent = t("passwordLabel");
    $("btn-login-submit").textContent = t("loginBtn");
    if ($("show-forgot-btn")) $("show-forgot-btn").textContent = t("forgotLink");
    if ($("lbl-forgot-title")) $("lbl-forgot-title").textContent = t("forgotTitle");
    if ($("lbl-forgot-contact")) $("lbl-forgot-contact").textContent = t("forgotContactLabel");
    if ($("send-forgot-otp-btn")) $("send-forgot-otp-btn").textContent = t("forgotSendOtp");
    if ($("fill-forgot-otp-btn")) $("fill-forgot-otp-btn").textContent = t("fillOtpBtn");
    if ($("lbl-forgot-otp")) $("lbl-forgot-otp").textContent = t("forgotOtpLabel");
    if ($("forgot-otp")) $("forgot-otp").placeholder = t("otpPlaceholder");
    if ($("lbl-forgot-pw")) $("lbl-forgot-pw").textContent = t("forgotNewPwLabel");
    if ($("btn-forgot-submit")) $("btn-forgot-submit").textContent = t("forgotSubmit");
    if ($("back-to-login-btn")) $("back-to-login-btn").textContent = t("backToLogin");
    $("fill-otp-btn").textContent = t("fillOtpBtn");
    $("lbl-motive-title").textContent = t("motiveTitle");
    $("lbl-motive-body").textContent = t("motiveBody");
    $("lbl-analytics-title").textContent = t("analyticsTitle");
    $("lbl-sunnah12-title").textContent = t("sunnah12Title");
    $("lbl-quran-reader-title").textContent = t("quranReaderTitle");
    $("lbl-history-title").textContent = t("historyTitle");
    $("lbl-zakat-title").textContent = t("zakatTitle");
    if ($("lbl-zakat-pill")) $("lbl-zakat-pill").textContent = t("zakatPill");
    if ($("lbl-z-nisab-std")) $("lbl-z-nisab-std").textContent = t("zNisabStdLabel");
    if ($("z-refresh-nisab-btn")) $("z-refresh-nisab-btn").textContent = t("zRefreshBtn");
    if ($("lbl-z-cash")) $("lbl-z-cash").textContent = t("zCash");
    if ($("lbl-z-gold")) $("lbl-z-gold").textContent = t("zGold");
    if ($("lbl-z-biz")) $("lbl-z-biz").textContent = t("zBiz");
    if ($("lbl-z-debt")) $("lbl-z-debt").textContent = t("zDebt");
    if ($("lbl-z-nisab")) $("lbl-z-nisab").textContent = t("zNisab");
    if ($("lbl-duas-source-pill")) $("lbl-duas-source-pill").textContent = t("duasSourcePill");
    if ($("lbl-calendar-title")) $("lbl-calendar-title").textContent = t("calendarTitle");

    $("lbl-reg-name").textContent = t("nameLabel");
    $("lbl-reg-roll").textContent = t("rollLabel");
    $("lbl-reg-batch").textContent = t("batchLabel");
    $("lbl-reg-contact").textContent = t("contactLabel");
    $("send-otp-btn").textContent = t("sendOtpBtn");
    $("lbl-reg-otp").textContent = t("otpLabel");
    $("reg-otp").placeholder = t("otpPlaceholder");
    $("lbl-reg-password").textContent = t("passwordLabel");
    $("btn-reg-submit").textContent = t("registerBtn");

    setTabText("tab-btn-takbir", t("tabTakbir"));
    setTabText("tab-btn-checklist", t("tabChecklist"));
    setTabText("tab-btn-quran", t("tabQuran"));
    setTabText("tab-btn-divisions", bn ? "জেনারেল ও আলেম" : "General & Alim");
    setTabText("tab-btn-library", t("tabLibrary"));
    if ($("mnav-takbir")) $("mnav-takbir").textContent = t("mnavTakbir");
    if ($("mnav-checklist")) $("mnav-checklist").textContent = t("mnavChecklist");
    if ($("mnav-quran")) $("mnav-quran").textContent = t("mnavQuran");
    if ($("mnav-divisions")) $("mnav-divisions").textContent = bn ? "বিভাগ" : "Divisions";
    if ($("mnav-library")) $("mnav-library").textContent = t("mnavLibrary");
    if ($("sw-update-text")) $("sw-update-text").textContent = bn ? "অ্যাপের নতুন ভার্সন প্রস্তুত আছে।" : "A new version of the app is ready.";
    if ($("sw-reload-btn")) $("sw-reload-btn").textContent = bn ? "এখনই আপডেট করুন" : "Update Now";
    if ($("footer-brand-note")) $("footer-brand-note").textContent = bn ? "আস-সুন্নাহ স্কিল ডেভেলপমেন্ট ইনস্টিটিউট — Daily Muhasaba PWA" : "As-Sunnah Skill Development Institute — Daily Muhasaba PWA";
    if ($("footer-admin-link")) $("footer-admin-link").textContent = t("adminLink");
    if ($("help-modal-btn")) $("help-modal-btn").textContent = bn ? "সহায়তা" : "Guide";
    if ($("mini-audio-stop-lbl")) $("mini-audio-stop-lbl").textContent = t("stopAudioBtn");
    if ($("lbl-onboard-title")) $("lbl-onboard-title").textContent = bn ? "দ্রুত শুরু করার ৩টি সহজ ধাপ" : "Quick Start in 3 Easy Steps";
    if ($("onboard-salah-btn")) $("onboard-salah-btn").textContent = bn ? "১. আজকের সালাত লিখুন" : "1. Log Today's Salah";
    if ($("onboard-deeds-btn")) $("onboard-deeds-btn").textContent = bn ? "২. ২৫টি আমল দেখুন" : "2. View 25 Deeds";
    if ($("onboard-install-btn")) $("onboard-install-btn").textContent = bn ? "৩. ফোনে অ্যাপ নিন" : "3. Install App";
    if ($("quick-help-title")) $("quick-help-title").textContent = bn ? "Daily Muhasaba ব্যবহার গাইড (১ মিনিটে)" : "Daily Muhasaba Quick Guide (1 Min)";
    if ($("quick-help-grid")) {
      const steps = bn
        ? [
            { title: "১. ৪০ দিন তাকবীর ও সুন্নাত", desc: "প্রতিদিনের দিন নম্বর বাছাই করে ৫ ওয়াক্ত সালাতের অবস্থা, ১২ রাকাত সুন্নাত ও সালাতুত দুহা সেভ করুন।" },
            { title: "২. ৪ মাস দৈনিক আমল ও রোজা", desc: "২৫টি আমলের স্লাইড বা চারকোনা বক্স মোডে আমল, তিলাওয়াত, রোজা ও তাহাজ্জুদ হিসাব রাখুন।" },
            { title: "৩. কুরআন, আমপারা ও কায়দা", desc: "পছন্দের ক্বারীর কণ্ঠে প্রতিটি আয়াত বা সম্পূর্ণ সূরা শুনুন এবং নিচের মিনি প্লেয়ারে নিয়ন্ত্রণ করুন।" },
            { title: "৪. দোয়া, কুইজ, ফোরাম ও অফলাইন", desc: "কুইজ দিন, উস্তাদকে প্রশ্ন পাঠান এবং অফলাইনেও নির্বিঘ্নে সেভ করুন—নেট পেলেই অটো সিঙ্ক হবে।" },
          ]
        : [
            { title: "1. 40-Day Takbir & Sunnah", desc: "Select a day 1–40 to log 5 daily prayers, 12 Sunnah Mu'akkadah rak'ahs, and Salatut Duha." },
            { title: "2. 4-Month 25 Deeds & Fasting", desc: "Track all 25 daily deeds in Slide or Grid mode along with Qur'an pages, fasting & Tahajjud." },
            { title: "3. Qur'an, Ampara & Qaida", desc: "Tap any Ayah or play full Surahs by your favorite Qari and control playback in the bottom mini bar." },
            { title: "4. Duas, Quizzes, Forum & Offline", desc: "Take Ustad quizzes, ask Scholar questions, and use offline with automatic background sync." },
          ];
      $("quick-help-grid").innerHTML = steps
        .map((st) => `<div class="help-step-item"><strong>${escapeHtml(st.title)}</strong><p class="brand-subtitle" style="margin:0; line-height:1.45;">${escapeHtml(st.desc)}</p></div>`)
        .join("");
    }
    updatePwaInstallVisibility();

    $("lbl-takbir-progress").textContent = t("takbirProgress");
    $("lbl-streak").textContent = t("currentStreak");
    $("lbl-total-takbir").textContent = t("totalTakbir");
    $("open-40day-report-btn").textContent = t("report40Btn");
    if ($("lbl-personal-goals-title")) $("lbl-personal-goals-title").textContent = t("personalGoalsTitle");
    if ($("lbl-goal-daily-takbir")) $("lbl-goal-daily-takbir").textContent = t("goalDailyTakbirLabel");
    if ($("lbl-goal-quran-pages")) $("lbl-goal-quran-pages").textContent = t("goalQuranPagesLabel");
    if ($("lbl-goal-target-pct")) $("lbl-goal-target-pct").textContent = t("goalTargetPctLabel");

    $("lbl-jumuah-title").textContent = t("jumuahTitle");
    $("lbl-jumuah-kahf").textContent = t("jumuahKahf");
    $("lbl-jumuah-durood").textContent = t("jumuahDurood");
    $("lbl-jumuah-early").textContent = t("jumuahEarly");
    $("lbl-select-day40").textContent = t("selectDay40");
    $("lbl-recovery-title").textContent = t("recoveryTitle");
    $("lbl-recovery-body").textContent = t("recoveryBody");
    $("lbl-report40-heading").textContent = t("report40Btn");
    $("export-my-csv-btn").textContent = t("exportCsvBtn");
    $("print-cert-btn").textContent = t("printCertBtn");

    $("btn-mode-slide").textContent = t("slideViewBtn");
    $("btn-mode-grid").textContent = t("gridViewBtn");
    $("lbl-extras-title").textContent = t("extrasTitle");
    $("lbl-fasting-reminder").textContent = t("fastingReminder");
    $("lbl-fasting").textContent = t("fastingLabel");
    $("lbl-quran").textContent = t("quranPagesLabel");
    $("lbl-tahajjud-title").textContent = t("tahajjudCalcTitle");
    $("lbl-sunset").textContent = t("sunsetLabel");
    $("lbl-fajr").textContent = t("fajrLabel");
    $("lbl-journal").textContent = t("journalLabel");
    $("extra-journal").placeholder = t("journalPlaceholder");
    if ($("lbl-sadaqah-done")) $("lbl-sadaqah-done").textContent = t("sadaqahDoneLabel");
    if ($("extra-sadaqah-note")) $("extra-sadaqah-note").placeholder = t("sadaqahNotePlaceholder");
    $("save-extras-btn").textContent = t("saveBtn");

    $("lbl-duas-section").textContent = t("duasSection");
    if ($("lbl-pdfs-section")) $("lbl-pdfs-section").textContent = t("pdfsSection");
    $("lbl-feedback-section").textContent = t("feedbackSection");
    $("lbl-leaderboard-section").textContent = t("leaderboardSection");
    $("lbl-qa-section").textContent = t("qaSection");
    $("qa-title").placeholder = t("askTitlePlaceholder");
    $("qa-body").placeholder = t("askBodyPlaceholder");
    $("btn-qa-submit").textContent = t("askSubmit");
    $("lbl-settings-section").textContent = t("settingsSection");
    $("save-pt-btn").textContent = t("saveBtn");

    const fastingSel = $("extra-fasting");
    const curFast = fastingSel.value || "none";
    fastingSel.innerHTML = `
      <option value="none">${t("fastingNone")}</option>
      <option value="mon_thu">${t("fastingMonThu")}</option>
      <option value="ayyam_beed">${t("fastingBeed")}</option>
      <option value="ramadan_fard">${t("fastingRamadan")}</option>
      <option value="other">${t("fastingOther")}</option>
    `;
    fastingSel.value = curFast;

    if ($("quran-qari-select")) {
      const curQ = $("quran-qari-select").value || "husary";
      $("quran-qari-select").innerHTML = bn
        ? `<option value="husary">ক্বারী শায়খ আল-হুসারী (মুআল্লিম / ধীর)</option><option value="alafasy">ক্বারী শায়খ মিশারি আল-আফাসী</option><option value="minshawi">ক্বারী শায়খ আল-মিনশাওয়ী</option>`
        : `<option value="husary">Qari Shaykh Al-Husary (Mu'allim Slow)</option><option value="alafasy">Qari Shaykh Mishary Alafasy</option><option value="minshawi">Qari Shaykh Al-Minshawy</option>`;
      $("quran-qari-select").value = curQ;
    }
    if ($("z-nisab-standard")) {
      const curStd = $("z-nisab-standard").value || "silver_595g";
      $("z-nisab-standard").innerHTML = bn
        ? `<option value="silver_595g">রূপা ভিত্তিক নিসাব — ৫৯৫ গ্রাম / সাড়ে ৫২ ভরি (সর্বজনস্বীকৃত)</option><option value="gold_87g">স্বর্ণ ভিত্তিক নিসাব — ৮৭.৪৮ গ্রাম / সাড়ে ৭ ভরি</option>`
        : `<option value="silver_595g">Silver Nisab — 595g / 52.5 Tola (Recommended)</option><option value="gold_87g">Gold Nisab — 87.48g / 7.5 Tola</option>`;
      $("z-nisab-standard").value = curStd;
    }

    populateQuranSurahSelect();
    applyTheme();
    updateSyncPill();
    if (state.user) {
      renderAll(true);
    }
  }

  function computeDayOffset(startDateStr) {
    if (!startDateStr) return 1;
    const todayDhaka = new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
    const startMs = Date.parse(startDateStr + "T00:00:00Z");
    const todayMs = Date.parse(todayDhaka + "T00:00:00Z");
    if (!Number.isFinite(startMs) || !Number.isFinite(todayMs)) return 1;
    const diff = Math.floor((todayMs - startMs) / (1000 * 60 * 60 * 24)) + 1;
    return Math.max(1, diff);
  }

  function renderBanner() {
    if (!state.user) return;
    const dates = window.formatDatesAuto(state.lang);
    $("user-greeting").textContent =
      state.lang === "bn"
        ? `আসসালামু আলাইকুম, ${state.user.name} (রোল: ${state.user.roll} • ${state.user.batch_name})`
        : `Assalamu Alaikum, ${state.user.name} (Roll: ${state.user.roll} • ${state.user.batch_name})`;
    $("auto-dates-line").textContent = `${dates.weekday ? dates.weekday + " • " : ""}${dates.gregorian}${dates.hijri ? " • " + dates.hijri : ""}`;

    // Jumu'ah card visibility
    if (dates.isFriday) {
      $("jumuah-card").classList.remove("hidden");
    } else {
      $("jumuah-card").classList.add("hidden");
    }

    // Next prayer & 5-10 min alert
    const times = state.user.prayer_times || { fajr: "05:15", dhuhr: "13:15", asr: "16:15", maghrib: "17:25", isha: "19:30" };
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    let nextP = null;
    let minDiff = Infinity;
    for (const w of window.WAQT_LIST) {
      const val = times[w.key];
      if (!val) continue;
      const [hh, mm] = val.split(":").map(Number);
      const mins = hh * 60 + mm;
      let diff = mins - nowMins;
      if (diff < 0) diff += 1440;
      if (diff < minDiff) {
        minDiff = diff;
        nextP = { w, val, diff };
      }
    }
    if (nextP) {
      const wName = state.lang === "bn" ? nextP.w.bn : nextP.w.en;
      const hrs = Math.floor(nextP.diff / 60);
      const rem = nextP.diff % 60;
      $("next-prayer-pill").textContent = `${t("nextPrayer")}: ${wName} (${nextP.val}) • ${hrs}h ${rem}m`;
      if (nextP.diff <= 15) {
        $("jamaat-alert-pill").textContent = t("jamaatAlert");
        $("jamaat-alert-pill").classList.remove("hidden");
      } else {
        $("jamaat-alert-pill").classList.add("hidden");
      }
    }
  }

  function getPrayerEntry(dayNum, waqt) {
    return state.prayerLogs.find((r) => r.day_number === dayNum && r.waqt === waqt);
  }

  function renderPersonalGoals() {
    const goals = state.personalGoals;
    if ($("goal-daily-takbir") && document.activeElement !== $("goal-daily-takbir")) {
      $("goal-daily-takbir").value = goals.dailyTakbir;
    }
    if ($("goal-quran-pages") && document.activeElement !== $("goal-quran-pages")) {
      $("goal-quran-pages").value = goals.quranPages;
    }
    if ($("goal-target-pct") && document.activeElement !== $("goal-target-pct")) {
      $("goal-target-pct").value = goals.targetPct;
    }

    const dayTakbir = state.prayerLogs.filter((r) => r.day_number === state.selectedDay40 && r.got_first_takbir === 1).length;
    const totalTakbir = state.prayerLogs.filter((r) => r.got_first_takbir === 1).length;
    const overallPct = Math.min(100, Math.round((totalTakbir / 200) * 100));
    const selDate = selectedPrayerDate();
    const ex = state.extras.find((e) => e.log_date === selDate) || {};
    const quranRead = Number(ex.quran_pages || 0);

    const dailyRatio = Math.min(100, Math.round((dayTakbir / Math.max(1, goals.dailyTakbir)) * 100));
    const quranRatio = goals.quranPages > 0 ? Math.min(100, Math.round((quranRead / goals.quranPages) * 100)) : 100;
    const targetRatio = Math.min(100, Math.round((overallPct / Math.max(1, goals.targetPct)) * 100));

    const summaryEl = $("personal-goal-summary");
    if (summaryEl) {
      summaryEl.innerHTML =
        state.lang === "bn"
          ? `<span class="brand-subtitle">দৈনিক লক্ষ্য: ${dayTakbir}/${goals.dailyTakbir} ওয়াক্ত • ৪০-দিন লক্ষ্য: ${overallPct}%/${goals.targetPct}%</span>`
          : `<span class="brand-subtitle">Daily Goal: ${dayTakbir}/${goals.dailyTakbir} prayers • 40-Day Goal: ${overallPct}%/${goals.targetPct}%</span>`;
    }

    const statusEl = $("personal-goal-status");
    if (statusEl) {
      statusEl.textContent = dayTakbir >= goals.dailyTakbir || overallPct >= goals.targetPct ? t("goalOnTrack") : t("goalKeepGoing");
    }

    const barsEl = $("personal-goals-bars");
    if (barsEl) {
      const bn = state.lang === "bn";
      barsEl.innerHTML = `
        <div class="stack-sm">
          <div style="display:flex; justify-content:space-between; font-size:0.82rem;">
            <span>${bn ? `দিন ${state.selectedDay40} তাকবীর লক্ষ্য` : `Day ${state.selectedDay40} Takbir Goal`}</span>
            <span>${dayTakbir} / ${goals.dailyTakbir}</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${dailyRatio}%"></div></div>
          <div style="display:flex; justify-content:space-between; font-size:0.82rem;">
            <span>${bn ? "দৈনিক কুরআন লক্ষ্য" : "Daily Qur'an Goal"}</span>
            <span>${quranRead} / ${goals.quranPages} ${bn ? "পৃষ্ঠা" : "pages"}</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${quranRatio}%"></div></div>
          <div style="display:flex; justify-content:space-between; font-size:0.82rem;">
            <span>${bn ? "৪০ দিনের সামগ্রিক লক্ষ্য" : "40-Day Target"}</span>
            <span>${overallPct}% / ${goals.targetPct}%</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${targetRatio}%"></div></div>
        </div>
      `;
    }
  }

  function renderTakbirTab() {
    if ($("welcome-onboarding-tip")) {
      const dismissed = localStorage.getItem("ft_onboard_dismissed") === "1";
      $("welcome-onboarding-tip").classList.toggle("hidden", dismissed);
    }
    const totalTakbir = state.prayerLogs.filter((r) => r.got_first_takbir === 1).length;
    const pct = Math.min(100, Math.round((totalTakbir / 200) * 100));
    $("stat-takbir-pct").textContent = `${pct}% (${totalTakbir}/200)`;
    $("stat-takbir-bar").style.width = `${pct}%`;
    $("stat-streak").textContent = `${state.prayerStats.streak || 0} ${t("daysCompleted")}`;
    $("stat-total-takbir").textContent = `${totalTakbir} / 200`;

    renderPersonalGoals();

    // Day 1..40 strip
    const strip = $("day40-strip");
    let stripHtml = "";
    for (let d = 1; d <= 40; d++) {
      const dayTakbirCount = state.prayerLogs.filter((r) => r.day_number === d && r.got_first_takbir === 1).length;
      const isComplete = dayTakbirCount === 5;
      stripHtml += `<button type="button" class="day-btn ${d === state.selectedDay40 ? "active" : ""} ${isComplete ? "complete" : ""}" data-day40="${d}">
        <span>${d}</span>
        <span style="font-size:0.7rem; opacity:0.8;">${dayTakbirCount}/5</span>
      </button>`;
    }
    strip.innerHTML = stripHtml;
    centerActiveDayInStrip(strip);
    strip.querySelectorAll("[data-day40]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedDay40 = Number(btn.dataset.day40);
        renderTakbirTab();
      });
    });

    $("selected-day-label").textContent =
      state.lang === "bn" ? `দিন ${state.selectedDay40} / ৪০ (${selectedPrayerDate()})` : `Day ${state.selectedDay40} / 40 (${selectedPrayerDate()})`;

    // 5 Waqt Cards
    const container = $("waqt-cards-container");
    const statuses = [
      { key: "jamaah_takbir", labelKey: "statusTakbir", takbir: 1, cls: "selected" },
      { key: "jamaah_late", labelKey: "statusJamaah", takbir: 0, cls: "selected-warn" },
      { key: "alone", labelKey: "statusAlone", takbir: 0, cls: "selected-warn" },
      { key: "qaza", labelKey: "statusQaza", takbir: 0, cls: "selected-warn" },
      { key: "missed", labelKey: "statusMissed", takbir: 0, cls: "selected-danger" },
    ];
    const defaultTimes = state.user?.prayer_times || {};
    container.innerHTML = window.WAQT_LIST.map((w) => {
      const saved = getPrayerEntry(state.selectedDay40, w.key);
      const isLocked = !!saved;
      const draftKey = `${state.selectedDay40}_${w.key}`;
      const existing = saved || state.prayerDrafts[draftKey] || {
        prayed_status: "",
        got_first_takbir: 0,
        prayed_time: defaultTimes[w.key] || "",
        dua_after: 0,
        kalima_tasbih: 0,
        description: "",
      };
      const timeId = `wt_${state.selectedDay40}_${w.key}`;
      return `
        <div class="prayer-card ${existing.got_first_takbir ? "takbir-done" : ""} ${isLocked ? "locked" : ""}" data-waqt="${w.key}" data-locked="${isLocked ? "1" : "0"}">
          <div class="waqt-card-head">
            <div class="waqt-card-title-row">
              <strong class="waqt-title">${state.lang === "bn" ? w.bn : w.en}</strong>
              ${isLocked ? `<span class="pill gold waqt-lock-pill">${t("prayerLockedBadge")}</span>` : ""}
            </div>
            <div class="waqt-time-wrap">
              <label for="${timeId}" class="brand-subtitle waqt-time-lbl">${t("timeLabel")}</label>
              <input id="${timeId}" type="time" class="input waqt-time" value="${escapeHtml(existing.prayed_time || "")}" ${isLocked ? "disabled" : ""} />
            </div>
          </div>
          <div class="status-chips">
            ${statuses
              .map(
                (st) => `<button type="button" class="chip-btn ${existing.prayed_status === st.key ? st.cls : ""}" data-status="${st.key}" data-takbir="${st.takbir}" data-cls="${st.cls}" ${isLocked ? "disabled" : ""}>${t(st.labelKey)}</button>`
              )
              .join("")}
          </div>
          <div class="waqt-card-checks">
            <label style="display:flex; align-items:center; gap:5px; cursor:${isLocked ? "default" : "pointer"};">
              <input type="checkbox" class="waqt-dua" ${existing.dua_after ? "checked" : ""} ${isLocked ? "disabled" : ""} />
              <span>${t("duaAfterLabel")}</span>
            </label>
            <label style="display:flex; align-items:center; gap:5px; cursor:${isLocked ? "default" : "pointer"};">
              <input type="checkbox" class="waqt-kalima" ${existing.kalima_tasbih ? "checked" : ""} ${isLocked ? "disabled" : ""} />
              <span>${t("kalimaLabel")}</span>
            </label>
          </div>
          <div class="waqt-card-actions">
            <input type="text" class="input waqt-desc" placeholder="${escapeHtml(t("notePlaceholder"))}" value="${escapeHtml(existing.description || "")}" ${isLocked ? "disabled" : ""} />
            <button type="button" class="btn btn-primary btn-sm save-waqt-btn" ${isLocked ? "disabled" : ""}>${isLocked ? t("lockedLabel") : t("submitLockBtn")}</button>
          </div>
        </div>
      `;
    }).join("");

    container.querySelectorAll(".prayer-card").forEach((card) => {
      if (card.dataset.locked === "1") return;
      const waqt = card.dataset.waqt;
      const draftKey = `${state.selectedDay40}_${waqt}`;
      const draft = state.prayerDrafts[draftKey] || {
        prayed_status: "",
        got_first_takbir: 0,
        prayed_time: card.querySelector(".waqt-time").value,
        dua_after: 0,
        kalima_tasbih: 0,
        description: "",
      };

      const syncDraftFromDom = () => {
        draft.prayed_time = card.querySelector(".waqt-time").value;
        draft.dua_after = card.querySelector(".waqt-dua").checked ? 1 : 0;
        draft.kalima_tasbih = card.querySelector(".waqt-kalima").checked ? 1 : 0;
        draft.description = card.querySelector(".waqt-desc").value;
        state.prayerDrafts[draftKey] = draft;
      };

      card.querySelectorAll("[data-status]").forEach((btn) => {
        btn.addEventListener("click", () => {
          draft.prayed_status = btn.dataset.status;
          draft.got_first_takbir = Number(btn.dataset.takbir);
          syncDraftFromDom();
          card.querySelectorAll("[data-status]").forEach((b) => {
            b.classList.remove("selected", "selected-warn", "selected-danger");
          });
          btn.classList.add(btn.dataset.cls);
        });
      });

      card.querySelector(".waqt-time").addEventListener("change", syncDraftFromDom);
      card.querySelector(".waqt-dua").addEventListener("change", syncDraftFromDom);
      card.querySelector(".waqt-kalima").addEventListener("change", syncDraftFromDom);
      card.querySelector(".waqt-desc").addEventListener("input", syncDraftFromDom);

      card.querySelector(".save-waqt-btn").addEventListener("click", async () => {
        syncDraftFromDom();
        if (!draft.prayed_status) {
          showToast(t("selectStatusFirst"));
          return;
        }
        const payload = {
          day_number: state.selectedDay40,
          log_date: selectedPrayerDate(),
          waqt,
          prayed_status: draft.prayed_status,
          got_first_takbir: draft.prayed_status === "jamaah_takbir" ? 1 : 0,
          prayed_time: draft.prayed_time,
          dua_after: draft.dua_after,
          kalima_tasbih: draft.kalima_tasbih,
          description: draft.description,
          locked: 1,
        };
        const res = await saveWithOfflineFallback("/api/prayers/log", payload);
        if (res.ok || res.offline) {
          state.prayerLogs.push(payload);
          delete state.prayerDrafts[draftKey];
          saveOfflineCache();
          renderTakbirTab();
        }
        if (res.ok) {
          await refreshPrayersOnly();
        }
      });
    });

    renderSunnah12();
    renderAnalytics();
  }

  function renderSunnah12() {
    const slots = [
      { key: "fajr_2", rakah: 2, bn: "ফজরের পূর্বে (২)", en: "Before Fajr (2)" },
      { key: "dhuhr_4", rakah: 4, bn: "যোহরের পূর্বে (৪)", en: "Before Dhuhr (4)" },
      { key: "dhuhr_2", rakah: 2, bn: "যোহরের পরে (২)", en: "After Dhuhr (2)" },
      { key: "maghrib_2", rakah: 2, bn: "মাগরিবের পরে (২)", en: "After Maghrib (2)" },
      { key: "isha_2", rakah: 2, bn: "এশার পরে (২)", en: "After Isha (2)" },
      { key: "duha_2", rakah: 0, isDuha: true, bn: "সালাতুত দুহা (২–৮)", en: "Salatut Duha (2–8)" },
    ];
    const targetDate = selectedPrayerDate();
    if ($("fasting-stats-pill")) {
      const totalFasts = (state.extras || []).filter((e) => e.fasting_type && e.fasting_type !== "none").length;
      const curMonthPrefix = targetDate ? targetDate.slice(0, 7) : "";
      const monthFasts = (state.extras || []).filter(
        (e) => e.fasting_type && e.fasting_type !== "none" && String(e.log_date || "").startsWith(curMonthPrefix)
      ).length;
      $("fasting-stats-pill").textContent =
        state.lang === "bn"
          ? `মোট রোজা: ${totalFasts} দিন (এই মাসে ${monthFasts})`
          : `Total Fasts: ${totalFasts} (Month: ${monthFasts})`;
    }
    const ex = state.extras.find((e) => e.log_date === targetDate) || {};
    let s12 = {};
    try {
      s12 = typeof ex.sunnah_12_json === "string" ? JSON.parse(ex.sunnah_12_json || "{}") : (ex.sunnah_12 || {});
    } catch (e) { s12 = {}; }

    const total = slots.reduce((acc, s) => acc + (s12[s.key] ? s.rakah : 0), 0);
    const duhaDone = !!s12.duha_2;
    $("sunnah12-count").textContent = duhaDone
      ? `${total}/12 • ${state.lang === "bn" ? "দুহা" : "Duha"}`
      : `${total} / 12`;
    $("sunnah12-checks").innerHTML = slots
      .map(
        (s) => `<label class="s12-item ${s12[s.key] ? "checked" : ""}">
          <input type="checkbox" class="s12-chk" data-skey="${s.key}" ${s12[s.key] ? "checked" : ""} />
          <span>${state.lang === "bn" ? s.bn : s.en}</span>
        </label>`
      )
      .join("");

    $("sunnah12-checks").querySelectorAll(".s12-chk").forEach((chk) => {
      chk.addEventListener("change", async () => {
        const liveEx = state.extras.find((e) => e.log_date === targetDate) || {};
        const liveS12 = {};
        $("sunnah12-checks").querySelectorAll(".s12-chk").forEach((box) => {
          liveS12[box.dataset.skey] = box.checked ? 1 : 0;
        });
        const payload = {
          log_date: targetDate,
          fasting_type: liveEx.fasting_type || "none",
          quran_pages: Number(liveEx.quran_pages || 0),
          journal_note: liveEx.journal_note || "",
          jumuah_kahf: liveEx.jumuah_kahf ? 1 : 0,
          jumuah_durood: liveEx.jumuah_durood ? 1 : 0,
          jumuah_early: liveEx.jumuah_early ? 1 : 0,
          sadaqah_done: liveEx.sadaqah_done ? 1 : 0,
          sadaqah_note: liveEx.sadaqah_note || "",
          sunnah_12: liveS12,
        };
        const idx = state.extras.findIndex((e) => e.log_date === targetDate);
        const updated = Object.assign({}, liveEx, payload, { sunnah_12_json: JSON.stringify(liveS12) });
        if (idx >= 0) state.extras[idx] = updated;
        else state.extras.unshift(updated);
        await saveWithOfflineFallback("/api/extras/log", payload);
        renderSunnah12();
      });
    });
  }

  function renderAnalytics() {
    const bars = [];
    let fullDays = 0;
    for (let d = 1; d <= 40; d++) {
      const cnt = state.prayerLogs.filter((r) => r.day_number === d && r.got_first_takbir === 1).length;
      if (cnt === 5) fullDays++;
      const h = cnt === 0 ? 4 : Math.round((cnt / 5) * 34);
      const cls = cnt === 5 ? "perfect" : cnt > 0 ? "filled" : "";
      bars.push(`<div class="chart-bar ${cls}" style="height:${h}px;" title="Day ${d}: ${cnt}/5"></div>`);
    }
    $("takbir-chart-bars").innerHTML = bars.join("");
    const aloneCnt = state.prayerLogs.filter((r) => r.prayed_status === "alone" || r.prayed_status === "alone_ontime").length;
    const lateCnt = state.prayerLogs.filter((r) => r.prayed_status === "jamaah_late").length;
    const missedCnt = state.prayerLogs.filter((r) => r.prayed_status === "missed").length;
    $("analytics-summary").textContent =
      state.lang === "bn"
        ? `পূর্ণ ৫ ওয়াক্ত দিন: ${fullDays}/৪০ • পরে যুক্ত: ${lateCnt} • একাকী: ${aloneCnt} • মিস: ${missedCnt}`
        : `Perfect 5/5 Days: ${fullDays}/40 • Late: ${lateCnt} • Alone: ${aloneCnt} • Missed: ${missedCnt}`;
  }

  function render40DayReport() {
    const totalTakbir = state.prayerLogs.filter((r) => r.got_first_takbir === 1).length;
    const daysWithAny = new Set(state.prayerLogs.map((r) => r.day_number)).size;
    $("certificate-card").innerHTML = `
      <p class="brand-subtitle" style="margin:0;">${t("certSubtitle")}</p>
      <h2 style="margin:8px 0; color:var(--accent-primary);">${t("certTitle")}</h2>
      <p style="font-size:1.15rem; font-weight:600; margin:12px 0;">${escapeHtml(state.user.name)} — ${escapeHtml(state.user.batch_name)} (${state.lang === "bn" ? "রোল" : "Roll"}: ${escapeHtml(state.user.roll)})</p>
      <p style="margin:8px 0; color:var(--text-secondary);">
        ${
          state.lang === "bn"
            ? `মোট তাকবীরে উলা: <strong>${totalTakbir} / ২০০</strong> • স্ট্রিক: <strong>${state.prayerStats.streak} দিন</strong> • সক্রিয় দিন: <strong>${daysWithAny} / ৪০</strong>`
            : `Total First Takbirs: <strong>${totalTakbir} / 200</strong> • Streak: <strong>${state.prayerStats.streak} Days</strong> • Active Days: <strong>${daysWithAny} / 40</strong>`
        }
      </p>
    `;

    let rows = "";
    for (let d = 1; d <= 40; d++) {
      const cells = window.WAQT_LIST.map((w) => {
        const entry = getPrayerEntry(d, w.key);
        if (!entry) return `<td>—</td>`;
        if (entry.got_first_takbir) return `<td style="color:var(--accent-primary); font-weight:600;">★ ${escapeHtml(entry.prayed_time || "")}</td>`;
        return `<td style="color:var(--accent-gold-pill);">${escapeHtml(entry.prayed_status)}</td>`;
      }).join("");
      const notes = window.WAQT_LIST.map((w) => {
        const e = getPrayerEntry(d, w.key);
        return e && e.description ? `${state.lang === "bn" ? w.bn : w.en}: ${e.description}` : "";
      })
        .filter(Boolean)
        .join(" | ");
      rows += `<tr><td><strong>${d}</strong></td>${cells}<td style="text-align:left;">${escapeHtml(notes || "—")}</td></tr>`;
    }
    $("matrix-40-wrap").innerHTML = `
      <table class="matrix-table">
        <thead>
          <tr>
            <th>${t("matrixDayCol")}</th>
            ${window.WAQT_LIST.map((w) => `<th>${state.lang === "bn" ? w.bn : w.en}</th>`).join("")}
            <th>${t("matrixNotesCol")}</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }

  function getChecklistEntry(itemId) {
    return state.checklistLogs.find(
      (r) =>
        r.month_number === state.selectedMonth &&
        r.day_of_month === state.selectedDay30 &&
        r.item_id === itemId
    );
  }

  function getChecklistDraftKey(itemId) {
    return `${state.selectedMonth}_${state.selectedDay30}_${itemId}`;
  }

  function getChecklistWorkingState(item) {
    const draftKey = getChecklistDraftKey(item.id);
    if (state.checklistDrafts[draftKey]) {
      return state.checklistDrafts[draftKey];
    }
    const saved = getChecklistEntry(item.id);
    return {
      completed: saved ? (saved.completed ? 1 : 0) : 0,
      count_value: saved ? Number(saved.count_value || 0) : 0,
      description: saved ? (saved.description || "") : "",
      hasSaved: !!saved,
    };
  }

  function setChecklistDraft(item, patch) {
    const draftKey = getChecklistDraftKey(item.id);
    const cur = getChecklistWorkingState(item);
    state.checklistDrafts[draftKey] = Object.assign({}, cur, patch);
  }

  function updateChecklistProgressHeader() {
    const totalItems = state.checklistItems.length || 25;
    const completeThreshold = Math.max(1, Math.ceil(totalItems * 0.8));
    const todayCompleted = state.checklistLogs.filter(
      (r) => r.month_number === state.selectedMonth && r.day_of_month === state.selectedDay30 && r.completed === 1
    ).length;
    $("checklist-progress-label").textContent = `${t("monthLabel")} ${state.selectedMonth} • ${t("dayOfMonthLabel")} ${state.selectedDay30}: ${todayCompleted} / ${totalItems}`;
    const pct = totalItems ? Math.round((todayCompleted / totalItems) * 100) : 0;
    $("checklist-progress-bar").style.width = `${pct}%`;

    const activeDayBtn = $("day30-strip").querySelector(`[data-day30="${state.selectedDay30}"]`);
    if (activeDayBtn) {
      const spans = activeDayBtn.querySelectorAll("span");
      if (spans[1]) spans[1].textContent = `${todayCompleted}/${totalItems}`;
      activeDayBtn.classList.toggle("complete", todayCompleted >= completeThreshold);
    }
  }

  function renderChecklistTab() {
    const totalItems = state.checklistItems.length || 25;
    const completeThreshold = Math.max(1, Math.ceil(totalItems * 0.8));
    // Month 1..4 smart selector cards
    const ms = $("month-selector");
    ms.innerHTML = [1, 2, 3, 4]
      .map((m) => {
        const mDone = state.checklistLogs.filter((r) => r.month_number === m && r.completed === 1).length;
        const mPct = Math.min(100, Math.round((mDone / (30 * totalItems)) * 100));
        return `<button type="button" class="month-pill-card ${state.selectedMonth === m ? "active" : ""}" data-month="${m}">
          <strong>${t("monthLabel")} ${m}</strong>
          <span>${mPct}%</span>
        </button>`;
      })
      .join("");
    ms.querySelectorAll("[data-month]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedMonth = Number(btn.dataset.month);
        renderChecklistTab();
      });
    });

    // Day 1..30 strip
    const dstrip = $("day30-strip");
    let dhtml = "";
    for (let d = 1; d <= 30; d++) {
      const doneCnt = state.checklistLogs.filter(
        (r) => r.month_number === state.selectedMonth && r.day_of_month === d && r.completed === 1
      ).length;
      dhtml += `<button type="button" class="day-btn ${state.selectedDay30 === d ? "active" : ""} ${doneCnt >= completeThreshold ? "complete" : ""}" data-day30="${d}">
        <span>${d}</span>
        <span style="font-size:0.68rem; opacity:0.8;">${doneCnt}/${totalItems}</span>
      </button>`;
    }
    dstrip.innerHTML = dhtml;
    centerActiveDayInStrip(dstrip);
    dstrip.querySelectorAll("[data-day30]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedDay30 = Number(btn.dataset.day30);
        renderChecklistTab();
      });
    });

    updateChecklistProgressHeader();

    // Mode toggle buttons
    $("btn-mode-slide").className = `btn btn-sm ${state.checklistViewMode === "slide" ? "btn-primary" : ""}`;
    $("btn-mode-grid").className = `btn btn-sm ${state.checklistViewMode === "grid" ? "btn-primary" : ""}`;

    if (state.checklistViewMode === "slide") {
      $("checklist-slide-view").classList.remove("hidden");
      $("checklist-grid-view").classList.add("hidden");
      renderChecklistSlide();
    } else {
      $("checklist-slide-view").classList.add("hidden");
      $("checklist-grid-view").classList.remove("hidden");
      renderChecklistGrid();
    }

    renderExtrasForm();
  }

  function applyLocalChecklistEntry(item, completed, countValue, description) {
    const payload = {
      month_number: state.selectedMonth,
      day_of_month: state.selectedDay30,
      log_date: selectedChecklistDate(),
      item_id: item.id,
      completed: completed ? 1 : 0,
      count_value: Math.max(0, Number(countValue || 0)),
      description: description == null ? "" : String(description),
    };
    const idx = state.checklistLogs.findIndex(
      (r) =>
        r.month_number === state.selectedMonth &&
        r.day_of_month === state.selectedDay30 &&
        r.item_id === item.id
    );
    if (idx >= 0) state.checklistLogs[idx] = Object.assign({}, state.checklistLogs[idx], payload);
    else state.checklistLogs.push(payload);
    setChecklistDraft(item, {
      completed: payload.completed,
      count_value: payload.count_value,
      description: payload.description,
      hasSaved: true,
    });
    updateChecklistProgressHeader();
    return payload;
  }

  async function saveChecklistItem(item, completed, countValue, description, skipFullRender = false) {
    const timerKey = getChecklistDraftKey(item.id);
    if (checklistSyncTimers[timerKey]) {
      clearTimeout(checklistSyncTimers[timerKey]);
      delete checklistSyncTimers[timerKey];
    }
    const payload = applyLocalChecklistEntry(item, completed, countValue, description);
    await saveWithOfflineFallback("/api/checklist/log", payload);
    if (!skipFullRender) {
      renderChecklistTab();
    }
  }

  function scheduleChecklistSync(item, completed, countValue, description) {
    const timerKey = getChecklistDraftKey(item.id);
    const payload = applyLocalChecklistEntry(item, completed, countValue, description);
    clearTimeout(checklistSyncTimers[timerKey]);
    checklistSyncTimers[timerKey] = setTimeout(() => {
      delete checklistSyncTimers[timerKey];
      saveWithOfflineFallback("/api/checklist/log", payload);
    }, 450);
  }

  function renderChecklistSlide() {
    const stage = $("checklist-slide-view");
    if (!state.checklistItems.length) return;
    const idx = Math.max(0, Math.min(state.currentSlideIdx, state.checklistItems.length - 1));
    state.currentSlideIdx = idx;
    const item = state.checklistItems[idx];
    const work = getChecklistWorkingState(item);
    const title = state.lang === "bn" ? item.title_bn : item.title_en;

    const tasbihHtml =
      item.target_count > 1
        ? `
        <div class="tasbih-widget">
          <span class="tasbih-count" id="slide-tasbih-val">${work.count_value || 0} / ${item.target_count}</span>
          <button type="button" class="btn btn-primary btn-sm" id="slide-tasbih-tap">${t("tasbihTap")}</button>
          <button type="button" class="btn btn-sm" id="slide-tasbih-ten">${t("tasbihTen")}</button>
          <button type="button" class="btn btn-sm" id="slide-tasbih-reset">${t("tasbihReset")}</button>
        </div>`
        : "";

    const cat = getCategoryMeta(item.category);
    const isYes = work.completed === 1;
    const isNo = work.hasSaved && work.completed === 0;
    stage.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding-bottom:10px; border-bottom:1px solid var(--border-hairline);">
        <span class="pill gold">${idx + 1} / ${state.checklistItems.length}</span>
        <span id="slide-status-pill" class="pill ${isYes ? "success" : isNo ? "danger" : ""}" style="gap:6px;">
          ${cat.svg}
          <span id="slide-status-text">${isYes ? t("markedDone") : isNo ? t("markedNotDone") : (state.lang === "bn" ? cat.bn : cat.en)}</span>
        </span>
      </div>
      <div style="display:flex; align-items:center; gap:12px;">
        <div class="cat-icon" style="width:44px; height:44px;" aria-hidden="true">${cat.svg}</div>
        <h3 style="margin:0; font-size:1.25rem;">${item.id}. ${escapeHtml(title)}</h3>
      </div>
      ${tasbihHtml}
      <div class="yesno-group">
        <button type="button" class="yesno-btn ${isYes ? "active-yes" : ""}" id="slide-yes-btn">✓ ${t("yesLabel")}</button>
        <button type="button" class="yesno-btn ${isNo ? "active-no" : ""}" id="slide-no-btn">✕ ${t("noLabel")}</button>
      </div>
      <div class="field">
        <label for="slide-desc">${escapeHtml(t("notePlaceholder"))}</label>
        <textarea class="textarea" id="slide-desc" placeholder="${escapeHtml(t("notePlaceholder"))}">${escapeHtml(work.description || "")}</textarea>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn" id="slide-prev-btn" ${idx === 0 ? "disabled" : ""}>${t("prevSlide")}</button>
          <button type="button" class="btn" id="slide-next-btn" ${idx === state.checklistItems.length - 1 ? "disabled" : ""}>${t("nextSlide")}</button>
        </div>
        <button type="button" class="btn btn-primary" id="slide-save-note-btn">${t("saveBtn")}</button>
      </div>
    `;

    const updateSlideIndicatorsInPlace = () => {
      const cur = getChecklistWorkingState(item);
      const yes = cur.completed === 1;
      const no = cur.hasSaved && cur.completed === 0;
      if ($("slide-tasbih-val")) {
        $("slide-tasbih-val").textContent = `${cur.count_value || 0} / ${item.target_count}`;
      }
      $("slide-yes-btn").classList.toggle("active-yes", yes);
      $("slide-no-btn").classList.toggle("active-no", no);
      const pill = $("slide-status-pill");
      const stTxt = $("slide-status-text");
      if (pill && stTxt) {
        pill.className = `pill ${yes ? "success" : no ? "danger" : ""}`;
        stTxt.textContent = yes ? t("markedDone") : no ? t("markedNotDone") : (state.lang === "bn" ? cat.bn : cat.en);
      }
    };

    $("slide-desc").addEventListener("input", () => {
      setChecklistDraft(item, { description: $("slide-desc").value });
    });

    $("slide-yes-btn").addEventListener("click", () => {
      const cur = getChecklistWorkingState(item);
      const desc = $("slide-desc").value;
      const nextCount = item.target_count > 1 ? Math.max(cur.count_value || 0, item.target_count) : 1;
      setChecklistDraft(item, { completed: 1, count_value: nextCount, description: desc, hasSaved: true });
      updateSlideIndicatorsInPlace();
      scheduleChecklistSync(item, 1, nextCount, desc);
    });

    $("slide-no-btn").addEventListener("click", () => {
      const desc = $("slide-desc").value;
      setChecklistDraft(item, { completed: 0, count_value: 0, description: desc, hasSaved: true });
      updateSlideIndicatorsInPlace();
      scheduleChecklistSync(item, 0, 0, desc);
      $("slide-desc").focus();
    });

    $("slide-prev-btn").addEventListener("click", () => {
      setChecklistDraft(item, { description: $("slide-desc").value });
      if (state.currentSlideIdx > 0) {
        state.currentSlideIdx--;
        renderChecklistSlide();
      }
    });

    $("slide-next-btn").addEventListener("click", () => {
      setChecklistDraft(item, { description: $("slide-desc").value });
      if (state.currentSlideIdx < state.checklistItems.length - 1) {
        state.currentSlideIdx++;
        renderChecklistSlide();
      }
    });

    $("slide-save-note-btn").addEventListener("click", async () => {
      const cur = getChecklistWorkingState(item);
      const desc = $("slide-desc").value;
      const done = cur.completed ? 1 : 0;
      const cnt = done ? (item.target_count > 1 ? (cur.count_value > 0 ? cur.count_value : item.target_count) : 1) : 0;
      await saveChecklistItem(item, done, cnt, desc);
      if (state.currentSlideIdx < state.checklistItems.length - 1) {
        state.currentSlideIdx++;
        renderChecklistSlide();
      }
    });

    if (item.target_count > 1) {
      const updateTasbihInPlace = (delta, reset = false) => {
        const cur = getChecklistWorkingState(item);
        const desc = $("slide-desc").value;
        const nextVal = reset ? 0 : (cur.count_value || 0) + delta;
        const nextDone = reset ? 0 : (nextVal >= item.target_count ? 1 : (cur.completed ? 1 : 0));
        setChecklistDraft(item, {
          completed: nextDone,
          count_value: nextVal,
          description: desc,
          hasSaved: true,
        });
        updateSlideIndicatorsInPlace();
        scheduleChecklistSync(item, nextDone, nextVal, desc);
      };
      $("slide-tasbih-tap").addEventListener("click", () => updateTasbihInPlace(1, false));
      $("slide-tasbih-ten").addEventListener("click", () => updateTasbihInPlace(10, false));
      $("slide-tasbih-reset").addEventListener("click", () => updateTasbihInPlace(0, true));
    }
  }

  function renderChecklistGrid() {
    const grid = $("checklist-grid-view");
    grid.innerHTML = state.checklistItems
      .map((item) => {
        const work = getChecklistWorkingState(item);
        const isYes = work.completed === 1;
        const isNo = work.hasSaved && work.completed === 0;
        const title = state.lang === "bn" ? item.title_bn : item.title_en;
        const cat = getCategoryMeta(item.category);
        return `
          <article class="square-box ${isYes ? "done" : ""}" data-item-id="${item.id}">
            <div class="stack-sm">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                <div style="display:flex; align-items:center; gap:8px;">
                  <div class="cat-icon" aria-hidden="true">${cat.svg}</div>
                  <span class="pill">${item.id}</span>
                </div>
                <span class="pill grid-status-pill ${isYes ? "success" : isNo ? "danger" : ""}">${isYes ? t("markedDone") : isNo ? t("markedNotDone") : (state.lang === "bn" ? cat.bn : cat.en)}</span>
              </div>
              <div class="square-box-title">${escapeHtml(title)}</div>
              <div class="yesno-group">
                <button type="button" class="yesno-btn ${isYes ? "active-yes" : ""} grid-yes-btn">✓ ${t("yesLabel")}</button>
                <button type="button" class="yesno-btn ${isNo ? "active-no" : ""} grid-no-btn">✕ ${t("noLabel")}</button>
              </div>
              ${
                item.target_count > 1
                  ? `<div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                       <span class="pill gold grid-tasbih-val">${work.count_value || 0}/${item.target_count}</span>
                       <button type="button" class="btn btn-sm grid-tasbih-ten">+10</button>
                       <button type="button" class="btn btn-sm grid-tasbih-reset">${t("tasbihReset")}</button>
                     </div>`
                  : ""
              }
            </div>
            <div style="display:flex; gap:6px;">
              <input type="text" class="input grid-desc" style="min-height:38px; font-size:0.82rem; min-width:0;" placeholder="${escapeHtml(t("notePlaceholder"))}" value="${escapeHtml(work.description || "")}" />
              <button type="button" class="btn btn-sm btn-primary grid-save-btn">${t("saveBtn")}</button>
            </div>
          </article>
        `;
      })
      .join("");

    grid.querySelectorAll(".square-box").forEach((box) => {
      const id = Number(box.dataset.itemId);
      const item = state.checklistItems.find((i) => i.id === id);
      const yesBtn = box.querySelector(".grid-yes-btn");
      const noBtn = box.querySelector(".grid-no-btn");
      const descEl = box.querySelector(".grid-desc");
      const statusPill = box.querySelector(".grid-status-pill");
      const valPill = box.querySelector(".grid-tasbih-val");
      const cat = getCategoryMeta(item.category);

      const syncBoxUi = () => {
        const cur = getChecklistWorkingState(item);
        const yes = cur.completed === 1;
        const no = cur.hasSaved && cur.completed === 0;
        box.classList.toggle("done", yes);
        yesBtn.classList.toggle("active-yes", yes);
        noBtn.classList.toggle("active-no", no);
        if (valPill) valPill.textContent = `${cur.count_value || 0}/${item.target_count}`;
        if (statusPill) {
          statusPill.className = `pill grid-status-pill ${yes ? "success" : no ? "danger" : ""}`;
          statusPill.textContent = yes ? t("markedDone") : no ? t("markedNotDone") : (state.lang === "bn" ? cat.bn : cat.en);
        }
      };

      descEl.addEventListener("input", () => {
        setChecklistDraft(item, { description: descEl.value });
      });

      yesBtn.addEventListener("click", () => {
        const cur = getChecklistWorkingState(item);
        const nextCnt = item.target_count > 1 ? Math.max(cur.count_value || 0, item.target_count) : 1;
        setChecklistDraft(item, { completed: 1, count_value: nextCnt, description: descEl.value, hasSaved: true });
        syncBoxUi();
        scheduleChecklistSync(item, 1, nextCnt, descEl.value);
      });

      noBtn.addEventListener("click", () => {
        setChecklistDraft(item, { completed: 0, count_value: 0, description: descEl.value, hasSaved: true });
        syncBoxUi();
        scheduleChecklistSync(item, 0, 0, descEl.value);
        descEl.focus();
      });

      box.querySelector(".grid-save-btn").addEventListener("click", () => {
        const cur = getChecklistWorkingState(item);
        const done = cur.completed ? 1 : 0;
        const cnt = done ? (item.target_count > 1 ? (cur.count_value > 0 ? cur.count_value : item.target_count) : 1) : 0;
        saveChecklistItem(item, done, cnt, descEl.value, true).then(syncBoxUi);
      });

      const tenBtn = box.querySelector(".grid-tasbih-ten");
      if (tenBtn) {
        tenBtn.addEventListener("click", () => {
          const cur = getChecklistWorkingState(item);
          const nextVal = (cur.count_value || 0) + 10;
          const nextDone = nextVal >= item.target_count ? 1 : (cur.completed ? 1 : 0);
          setChecklistDraft(item, { completed: nextDone, count_value: nextVal, description: descEl.value, hasSaved: true });
          syncBoxUi();
          scheduleChecklistSync(item, nextDone, nextVal, descEl.value);
        });
      }

      const resetBtn = box.querySelector(".grid-tasbih-reset");
      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          setChecklistDraft(item, { completed: 0, count_value: 0, description: descEl.value, hasSaved: true });
          syncBoxUi();
          scheduleChecklistSync(item, 0, 0, descEl.value);
        });
      }
    });
  }

  function updateTahajjudCalc() {
    const s = $("calc-sunset").value || "17:20";
    const f = $("calc-fajr").value || "05:05";
    const [sh, sm] = s.split(":").map(Number);
    const [fh, fm] = f.split(":").map(Number);
    let sMin = sh * 60 + sm;
    let fMin = fh * 60 + fm;
    if (fMin <= sMin) fMin += 1440;
    const nightLen = fMin - sMin;
    const lastThirdStart = (sMin + Math.round((nightLen * 2) / 3)) % 1440;
    const hh = String(Math.floor(lastThirdStart / 60)).padStart(2, "0");
    const mm = String(lastThirdStart % 60).padStart(2, "0");
    $("tahajjud-result").textContent =
      state.lang === "bn" ? `উত্তম সময় শুরু: ${hh}:${mm}` : `Best Time Starts: ${hh}:${mm}`;
  }

  function renderIslamicCalendar() {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const todayDate = now.getDate();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const locale = state.lang === "bn" ? "bn-BD" : "en-US";
    let monthTitle = `${year}-${month + 1}`;
    try {
      monthTitle = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(now);
    } catch (e) {}
    $("calendar-month-badge").textContent = monthTitle;

    const weekdays = state.lang === "bn"
      ? ["রবি", "সোম", "মঙ্গল", "বুধ", "বৃহঃ", "শুক্র", "শনি"]
      : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    let html = weekdays.map((w) => `<div style="text-align:center; font-size:0.75rem; font-weight:600; color:var(--text-muted); padding:4px 0;">${w}</div>`).join("");
    for (let i = 0; i < firstDay; i++) html += `<div></div>`;
    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(year, month, d);
      const dow = dt.getDay();
      let hijriDay = "";
      let isBeed = false;
      try {
        const parts = new Intl.DateTimeFormat("en-US-u-ca-islamic-umalqura", { day: "numeric" }).formatToParts(dt);
        const dp = parts.find((p) => p.type === "day");
        if (dp) {
          hijriDay = dp.value;
          isBeed = ["13", "14", "15"].includes(dp.value);
        }
      } catch (e) {}
      const isToday = d === todayDate;
      const isSunnahFast = dow === 1 || dow === 4 || isBeed;
      const isFri = dow === 5;
      const bg = isToday
        ? "var(--accent-primary-btn); color:#fff;"
        : isFri
        ? "var(--accent-gold-soft);"
        : isSunnahFast
        ? "var(--accent-primary-soft);"
        : "var(--bg-subtle);";
      html += `<div style="border-radius:8px; padding:6px 4px; text-align:center; background:${bg}; font-size:0.8rem;" title="${isSunnahFast ? "Sunnah Fast Day" : isFri ? "Jumu'ah" : ""}">
        <div style="font-weight:600;">${d}</div>
        <div style="font-size:0.65rem; opacity:0.8;">${hijriDay ? "H" + hijriDay : ""}</div>
      </div>`;
    }
    $("islamic-calendar-grid").innerHTML = html;
  }

  function renderExtrasForm() {
    const targetDate = selectedChecklistDate();
    if ($("extras-date-pill")) {
      $("extras-date-pill").textContent = `${t("extrasDatePrefix")}: ${targetDate}`;
    }
    if ($("fasting-stats-pill")) {
      const totalFasts = (state.extras || []).filter((e) => e.fasting_type && e.fasting_type !== "none").length;
      const curMonthPrefix = targetDate ? targetDate.slice(0, 7) : "";
      const monthFasts = (state.extras || []).filter(
        (e) => e.fasting_type && e.fasting_type !== "none" && String(e.log_date || "").startsWith(curMonthPrefix)
      ).length;
      $("fasting-stats-pill").textContent =
        state.lang === "bn"
          ? `মোট রোজা: ${totalFasts} দিন (এই মাসে ${monthFasts})`
          : `Total Fasts: ${totalFasts} (Month: ${monthFasts})`;
    }
    const ex = state.extras.find((e) => e.log_date === targetDate) || {};
    $("extra-fasting").value = ex.fasting_type || "none";
    $("extra-quran").value = ex.quran_pages || 0;
    $("extra-journal").value = ex.journal_note || "";
    $("extra-sadaqah-done").checked = !!ex.sadaqah_done;
    $("extra-sadaqah-note").value = ex.sadaqah_note || "";
    $("jumuah-kahf").checked = !!ex.jumuah_kahf;
    $("jumuah-durood").checked = !!ex.jumuah_durood;
    $("jumuah-early").checked = !!ex.jumuah_early;
    updateTahajjudCalc();
    renderIslamicCalendar();
  }

  const DUA_HISN_BY_TITLE = {
    "সকাল-সন্ধ্যার সাইয়্যেদুল ইস্তেগফার": 79,
    "সালাতের পরের তাসবিহ ও আয়াতুল কুরসি": 66,
    "ওজুর পরের কালিমা ও দোয়া": 13,
    "খাওয়ার শুরু ও শেষের দোয়া": 180,
    "ঘুমানোর আগের দোয়া": 105,
    "সকাল-সন্ধ্যার দোয়া: বিসমিল্লাহিল্লাযি লা ইয়াদুররু (৩ বার)": 86,
    "সকাল-সন্ধ্যার দোয়া: রাদিতু বিল্লাহি রব্বা (৩ বার)": 82,
    "সকাল-সন্ধ্যার দোয়া: হাসবিয়াল্লাহু লা ইলাহা ইল্লা হুয়া (৭ বার)": 83,
    "সন্ধ্যার দোয়া: আউযু বিকালিমাতিল্লাহিত তাম্মাতি (৩ বার)": 88,
    "ঘুম থেকে জাগার পরের দোয়া": 1,
    "ঘর থেকে বের হওয়ার দোয়া": 16,
    "রুকু ও সিজদার তাসবিহ শেষে দোয়া (গুনাহ মাফের)": 34,
  };
  const DUA_HISN_BY_ID = {
    1: 79,
    2: 66,
    3: 13,
    4: 180,
    5: 105,
    6: 86,
    7: 82,
    8: 83,
    9: 88,
    10: 1,
    11: 16,
    12: 34,
  };

  function clearAudioElement(audio) {
    if (!audio) return;
    audio.onended = null;
    audio.onerror = null;
    audio.onabort = null;
    try {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    } catch (e) {}
  }

  function setMiniAudioBar(active, label = "") {
    const bar = $("mini-audio-bar");
    if (!bar) return;
    bar.classList.toggle("hidden", !active);
    if (active && $("mini-audio-title")) {
      $("mini-audio-title").textContent = label || (state.lang === "bn" ? "অডিও তিলাওয়াত চলছে..." : "Playing audio...");
    }
  }

  function playAudioUrlsStrict(urls, stopBtnId, sessionId, failMsgBn, failMsgEn, keepStopBtn = false, audioLabel = "") {
    return new Promise((resolve) => {
      const sid = sessionId || audioSessionSeq;
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        if (activeAudioCancel === cancelFn) {
          activeAudioCancel = null;
        }
        if (!keepStopBtn && stopBtnId && $(stopBtnId) && sid === audioSessionSeq) {
          $(stopBtnId).classList.add("hidden");
        }
        if (!keepStopBtn && sid === audioSessionSeq) {
          setMiniAudioBar(false);
        }
        resolve(ok);
      };
      const cancelFn = () => finish(false);
      activeAudioCancel = cancelFn;

      const tryNext = (idx) => {
        if (settled) return;
        if (quranPlayAllAbort || sid !== audioSessionSeq) {
          finish(false);
          return;
        }
        if (!navigator.onLine || idx >= urls.length) {
          if (sid === audioSessionSeq && !quranPlayAllAbort) {
            showToast(state.lang === "bn" ? failMsgBn : failMsgEn);
          }
          finish(false);
          return;
        }
        if (activeQuranAudio) {
          clearAudioElement(activeQuranAudio);
          activeQuranAudio = null;
        }
        const audio = new Audio(urls[idx]);
        activeQuranAudio = audio;
        if (stopBtnId && $(stopBtnId)) $(stopBtnId).classList.remove("hidden");
        const fallbackLabel =
          stopBtnId === "duas-stop-audio-btn"
            ? (state.lang === "bn" ? "দোয়ার অডিও চলছে..." : "Playing Dua Audio...")
            : (state.lang === "bn" ? "ক্বারীর তিলাওয়াত চলছে..." : "Playing Qari Recitation...");
        setMiniAudioBar(true, audioLabel || fallbackLabel);
        audio.onended = () => {
          if (sid !== audioSessionSeq || quranPlayAllAbort) {
            finish(false);
            return;
          }
          finish(true);
        };
        audio.onerror = () => {
          if (sid !== audioSessionSeq || quranPlayAllAbort) {
            finish(false);
            return;
          }
          tryNext(idx + 1);
        };
        audio.onabort = () => {
          if (sid !== audioSessionSeq || quranPlayAllAbort) {
            finish(false);
          }
        };
        audio.play().catch(() => {
          if (sid !== audioSessionSeq || quranPlayAllAbort) {
            finish(false);
            return;
          }
          tryNext(idx + 1);
        });
      };

      tryNext(0);
    });
  }

  async function speakDua(duaOrTitle, idxFallback = 0) {
    const dua = typeof duaOrTitle === "object" && duaOrTitle ? duaOrTitle : null;
    const hisnId =
      (dua && (DUA_HISN_BY_TITLE[dua.title_bn] || DUA_HISN_BY_ID[Number(dua.id)])) ||
      DUA_HISN_BY_ID[idxFallback + 1] ||
      79;
    stopQuranAudio();
    quranPlayAllAbort = false;
    const sid = audioSessionSeq;
    const urls = [
      `${API_BASE}/api/dua-audio?id=${hisnId}`,
      `https://www.hisnmuslim.com/audio/ar/${hisnId}.mp3`,
    ];
    const duaTitle = dua ? (state.lang === "bn" ? dua.title_bn : dua.title_en) : "";
    await playAudioUrlsStrict(
      urls,
      "duas-stop-audio-btn",
      sid,
      "দোয়ার অডিও লোড হয়নি; ইন্টারনেট সংযোগ পরীক্ষা করুন।",
      "Could not load Dua audio; please check connection.",
      false,
      duaTitle
    );
  }

  async function playQaidaAudio(mp3Url) {
    if (!mp3Url) return;
    stopQuranAudio();
    quranPlayAllAbort = false;
    const sid = audioSessionSeq;
    await playAudioUrlsStrict(
      [mp3Url],
      "quran-stop-audio-btn",
      sid,
      "কায়দার অডিও লোড হয়নি; ইন্টারনেট সংযোগ পরীক্ষা করুন।",
      "Could not load Qaida audio; please check connection.",
      false,
      state.lang === "bn" ? "নূরানী কায়দা তিলাওয়াত চলছে..." : "Noorani Qaida Lesson..."
    );
  }

  const OFFLINE_SURAHS = {
    1: {
      ayahs: [
        { ar: "بِسْمِ اللّٰهِ الرَّحْمٰنِ الرَّحِيْمِ", tr_bn: "বিসমিল্লাহির রাহমানির রাহীম", bn: "পরম করুণাময় অতি দয়ালু আল্লাহর নামে শুরু করছি।", en: "In the name of Allah, the Entirely Merciful, the Especially Merciful." },
        { ar: "اَلْحَمْدُ لِلّٰهِ رَبِّ الْعَالَمِيْنَ", tr_bn: "আলহামদু লিল্লাহি রাব্বিল আলামীন", bn: "সকল প্রশংসা জগতসমূহের প্রতিপালক আল্লাহর জন্য।", en: "All praise is due to Allah, Lord of the worlds." },
        { ar: "الرَّحْمٰنِ الرَّحِيْمِ", tr_bn: "আর-রাহমানির রাহীম", bn: "যিনি পরম করুণাময়, অতি দয়ালু।", en: "The Entirely Merciful, the Especially Merciful." },
        { ar: "مَالِكِ يَوْمِ الدِّيْنِ", tr_bn: "মালিকি ইয়াওমিদ্দীন", bn: "বিচার দিনের মালিক।", en: "Sovereign of the Day of Recompense." },
        { ar: "إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِيْنُ", tr_bn: "ইয়্যাকা না'বুদু ওয়া ইয়্যাকা নাসতাঈন", bn: "আমরা একমাত্র তোমারই ইবাদত করি এবং তোমারই কাছে সাহায্য চাই।", en: "It is You we worship and You we ask for help." },
        { ar: "اِهْدِنَا الصِّرَاطَ الْمُسْتَقِيْمَ", tr_bn: "ইহদিনাস সিরাতাল মুস্তাকীম", bn: "আমাদেরকে সরল পথ দেখাও।", en: "Guide us to the straight path." },
        { ar: "صِرَاطَ الَّذِيْنَ أَنْعَمْتَ عَلَيْهِمْ غَيْرِ الْمَغْضُوْبِ عَلَيْهِمْ وَلَا الضَّالِّيْنَ", tr_bn: "সিরাতাল্লাযীনা আন'আমতা আলাইহিম গাইরিল মাগদূবি আলাইহিম ওয়ালাদ্দাল্লীন", bn: "তাদের পথ, যাদের তুমি অনুগ্রহ করেছ—যাদের ওপর গজব পড়েনি এবং যারা পথভ্রষ্টও নয়।", en: "The path of those upon whom You have bestowed favor, not of those who have evoked anger or of those who are astray." },
      ],
    },
    112: {
      ayahs: [
        { ar: "قُلْ هُوَ اللّٰهُ أَحَدٌ", tr_bn: "কুল হুওয়াল্লাহু আহাদ", bn: "বলুন, তিনিই আল্লাহ, একক ও অদ্বিতীয়।", en: "Say, He is Allah, who is One." },
        { ar: "اَللّٰهُ الصَّمَدُ", tr_bn: "আল্লাহুস সামাদ", bn: "আল্লাহ অমুখাপেক্ষী।", en: "Allah, the Eternal Refuge." },
        { ar: "لَمْ يَلِدْ وَلَمْ يُوْلَدْ", tr_bn: "লাম ইয়ালিদ ওয়া লাম ইউলাদ", bn: "তিনি কাউকে জন্ম দেননি এবং তাঁকেও জন্ম দেওয়া হয়নি।", en: "He neither begets nor is born." },
        { ar: "وَلَمْ يَكُنْ لَّهُ كُفُوًا أَحَدٌ", tr_bn: "ওয়া লাম ইয়াকুল লাহু কুফুওয়ান আহাদ", bn: "এবং তাঁর সমতুল্য কেউ নেই।", en: "Nor is there to Him any equivalent." },
      ],
    },
    113: {
      ayahs: [
        { ar: "قُلْ أَعُوْذُ بِرَبِّ الْفَلَقِ", tr_bn: "কুল আঊযু বিরাব্বিল ফালাক", bn: "বলুন, আমি আশ্রয় চাই ভোরের রবের নিকট।", en: "Say, I seek refuge in the Lord of daybreak." },
        { ar: "مِنْ شَرِّ مَا خَلَقَ", tr_bn: "মিন শাররি মা খালাক", bn: "তিনি যা সৃষ্টি করেছেন তার অনিষ্ট থেকে।", en: "From the evil of that which He created." },
        { ar: "وَمِنْ شَرِّ غَاسِقٍ إِذَا وَقَبَ", tr_bn: "ওয়া মিন শাররি গাসিক্বিন ইযা ওয়াক্বাব", bn: "এবং রাতের অন্ধকারের অনিষ্ট থেকে, যখন তা গভীর হয়।", en: "And from the evil of darkness when it settles." },
        { ar: "وَمِنْ شَرِّ النَّفّٰثٰتِ فِي الْعُقَدِ", tr_bn: "ওয়া মিন শাররিন নাফফাছাতি ফিল উক্বাদ", bn: "এবং গ্রন্থিতে ফুঁৎকার দানকারী নারীদের অনিষ্ট থেকে।", en: "And from the evil of the blowers in knots." },
        { ar: "وَمِنْ شَرِّ حَاسِدٍ إِذَا حَسَدَ", tr_bn: "ওয়া মিন শাররি হাসিদিন ইযা হাসাদ", bn: "এবং হিংসুকের অনিষ্ট থেকে, যখন সে হিংসা করে।", en: "And from the evil of an envier when he envies." },
      ],
    },
    114: {
      ayahs: [
        { ar: "قُلْ أَعُوْذُ بِرَبِّ النَّاسِ", tr_bn: "কুল আঊযু বিরাব্বিন নাস", bn: "বলুন, আমি আশ্রয় গ্রহণ করছি মানুষের পালনকর্তার নিকট।", en: "Say, I seek refuge in the Lord of mankind." },
        { ar: "مَلِكِ النَّاسِ", tr_bn: "মালিকিন নাস", bn: "মানুষের অধিপতির নিকট।", en: "The Sovereign of mankind." },
        { ar: "إِلٰهِ النَّاسِ", tr_bn: "ইলাহিন নাস", bn: "মানুষের ইলাহের নিকট।", en: "The God of mankind." },
        { ar: "مِنْ شَرِّ الْوَسْوَاسِ الْخَنَّاسِ", tr_bn: "মিন শাররিল ওয়াসওয়াসিল খান্নাস", bn: "আত্মগোপনকারী কুমন্ত্রণাদাতার অনিষ্ট থেকে।", en: "From the evil of the retreating whisperer." },
        { ar: "الَّذِيْ يُوَسْوِسُ فِيْ صُدُوْرِ النَّاسِ", tr_bn: "আল্লাযী ইউওয়াসউইসু ফী সুদূরিন নাস", bn: "যে মানুষের অন্তরে কুমন্ত্রণা দেয়।", en: "Who whispers into the breasts of mankind." },
        { ar: "مِنَ الْجِنَّةِ وَالنَّاسِ", tr_bn: "মিনাল জিন্নাতি ওয়ান নাস", bn: "জিন ও মানুষের মধ্য থেকে।", en: "From among the jinn and mankind." },
      ],
    },
  };

  const OFFLINE_SURAH_START_GLOBAL = { 1: 1, 112: 6222, 113: 6226, 114: 6231 };

  function stopQuranAudio() {
    audioSessionSeq += 1;
    quranPlayAllAbort = true;
    if (activeAudioCancel) {
      const cancelFn = activeAudioCancel;
      activeAudioCancel = null;
      cancelFn();
    }
    if (activeQuranAudio) {
      clearAudioElement(activeQuranAudio);
      activeQuranAudio = null;
    }
    if ("speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    if ($("quran-stop-audio-btn")) $("quran-stop-audio-btn").classList.add("hidden");
    if ($("duas-stop-audio-btn")) $("duas-stop-audio-btn").classList.add("hidden");
    setMiniAudioBar(false);
  }

  function buildMaleQariUrls(globalNumber, refStr) {
    const qari = $("quran-qari-select")?.value || "husary";
    const urls = [];
    const parts = String(refStr || "").split(":");
    const pad3 = (v) => String(v).padStart(3, "0");
    if (parts.length === 2 && Number(parts[0]) > 0 && Number(parts[1]) > 0) {
      const sNum = Number(parts[0]);
      const aNum = Number(parts[1]);
      const s3 = pad3(sNum);
      const a3 = pad3(aNum);
      const gParam = globalNumber ? `&gnum=${Number(globalNumber)}` : "";
      urls.push(`${API_BASE}/api/qari-audio?qari=${encodeURIComponent(qari)}&surah=${sNum}&ayah=${aNum}${gParam}`);
      if (qari === "husary") {
        urls.push(`https://everyayah.com/data/Husary_Muallim_128kbps/${s3}${a3}.mp3`);
      } else if (qari === "minshawi") {
        urls.push(`https://everyayah.com/data/Minshawy_Murattal_128kbps/${s3}${a3}.mp3`);
        if (globalNumber) urls.push(`https://cdn.islamic.network/quran/audio/128/ar.minshawi/${globalNumber}.mp3`);
      } else {
        urls.push(`https://everyayah.com/data/Alafasy_128kbps/${s3}${a3}.mp3`);
        if (globalNumber) urls.push(`https://cdn.islamic.network/quran/audio/128/ar.alafasy/${globalNumber}.mp3`);
      }
    } else if (globalNumber) {
      if (qari === "minshawi") {
        urls.push(`https://cdn.islamic.network/quran/audio/128/ar.minshawi/${globalNumber}.mp3`);
      } else if (qari === "alafasy") {
        urls.push(`https://cdn.islamic.network/quran/audio/128/ar.alafasy/${globalNumber}.mp3`);
      }
    }
    return urls;
  }

  function playAyahMp3OrTts(globalNumber, fallbackArabic, refStr, sessionId, keepStopBtn = false) {
    const urls = navigator.onLine ? buildMaleQariUrls(globalNumber, refStr) : [];
    const ayahLbl = refStr
      ? (state.lang === "bn" ? `কুরআন তিলাওয়াত (${refStr})` : `Qur'an Recitation (${refStr})`)
      : "";
    return playAudioUrlsStrict(
      urls,
      "quran-stop-audio-btn",
      sessionId || audioSessionSeq,
      "ক্বারী অডিও লোড হয়নি; ইন্টারনেট সংযোগ পরীক্ষা করুন।",
      "Could not load Qari audio; please check connection.",
      keepStopBtn,
      ayahLbl
    );
  }

  function transliterateWordToBn(word) {
    const w = String(word || "")
      .toLowerCase()
      .replace(/['`’‘ʿʾ-]/g, "");
    if (!w) return "";
    const consMap = [
      ["kh", "খ"], ["gh", "গ"], ["sh", "শ"], ["th", "ছ"], ["dh", "য"], ["ch", "চ"], ["ph", "ফ"], ["zh", "য"],
      ["b", "ব"], ["c", "ক"], ["d", "দ"], ["f", "ফ"], ["g", "গ"], ["h", "হ"], ["j", "জ"], ["k", "ক"],
      ["l", "ল"], ["m", "ম"], ["n", "ন"], ["p", "প"], ["q", "ক্ব"], ["r", "র"], ["s", "স"], ["t", "ত"],
      ["v", "ভ"], ["w", "ও"], ["y", "ই"], ["z", "য"],
      ["ḥ", "হ"], ["ṣ", "স"], ["ṭ", "ত"], ["ẓ", "য"], ["ḍ", "দ"],
    ];
    const vowelStandalone = [
      ["aa", "আ"], ["ee", "ঈ"], ["ii", "ঈ"], ["oo", "ঊ"], ["uu", "ঊ"],
      ["ā", "আ"], ["ī", "ঈ"], ["ū", "ঊ"],
      ["a", "আ"], ["e", "এ"], ["i", "ই"], ["o", "ও"], ["u", "উ"],
    ];
    const vowelKar = [
      ["aa", "া"], ["ee", "ী"], ["ii", "ী"], ["oo", "ূ"], ["uu", "ূ"],
      ["ā", "া"], ["ī", "ী"], ["ū", "ূ"],
      ["a", "া"], ["e", "ে"], ["i", "ি"], ["o", "ো"], ["u", "ু"],
    ];

    let out = "";
    let i = 0;
    let lastWasCons = false;
    while (i < w.length) {
      let matched = false;
      const slice = w.slice(i);
      const vTable = lastWasCons ? vowelKar : vowelStandalone;
      for (const [lat, bn] of vTable) {
        if (slice.startsWith(lat)) {
          out += bn;
          i += lat.length;
          lastWasCons = false;
          matched = true;
          break;
        }
      }
      if (matched) continue;
      for (const [lat, bn] of consMap) {
        if (slice.startsWith(lat)) {
          out += bn;
          i += lat.length;
          lastWasCons = true;
          matched = true;
          break;
        }
      }
      if (!matched) {
        i += 1;
        lastWasCons = false;
      }
    }
    return out;
  }

  function latinToBanglaPronunciation(txt) {
    if (!txt) return "";
    return String(txt)
      .split(/(\s+)/)
      .map((part) => (/^\s+$/.test(part) ? part : transliterateWordToBn(part)))
      .join("")
      .trim();
  }

  function persistSurahToLocal(num, data) {
    try {
      state.surahCache[num] = data;
      const keys = Object.keys(state.surahCache);
      if (keys.length > 25) {
        delete state.surahCache[keys[0]];
      }
      localStorage.setItem("ft_surah_cache_v1", JSON.stringify(state.surahCache));
    } catch (e) {}
  }

  function renderQuranAyahCards(list) {
    const box = $("quran-ayahs-box");
    box.innerHTML = list
      .map(
        (item) => `<div class="card card-sm stack-sm">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <span class="pill gold">${item.ref}</span>
            <button type="button" class="btn btn-sm play-ayah-btn" data-gnum="${item.globalNum || 0}" data-ref="${escapeHtml(item.ref)}" data-ar="${escapeHtml(item.ar)}">${t("listenAyahBtn")}</button>
          </div>
          <p class="arabic-text play-ayah-tap" title="${escapeHtml(t("listenAyahBtn"))}" data-gnum="${item.globalNum || 0}" data-ref="${escapeHtml(item.ref)}" data-ar="${escapeHtml(item.ar)}" style="margin:0; cursor:pointer;">${escapeHtml(item.ar)}</p>
          <p style="margin:0; font-weight:500; color:var(--accent-primary);">${t("pronunciationLabel")} ${escapeHtml(item.tr)}</p>
          <p style="margin:0; color:var(--text-secondary);">${t("meaningLabel")} ${escapeHtml(item.meaning)}</p>
        </div>`
      )
      .join("");
    const playSingle = (el) => {
      stopQuranAudio();
      quranPlayAllAbort = false;
      playAyahMp3OrTts(Number(el.dataset.gnum || 0), el.dataset.ar, el.dataset.ref, audioSessionSeq);
    };
    box.querySelectorAll(".play-ayah-btn, .play-ayah-tap").forEach((el) => {
      el.addEventListener("click", () => playSingle(el));
    });
  }

  function getActiveSurahAudioQueue(num) {
    const cached = state.surahCache[num];
    if (cached && cached.arEd && cached.arEd.ayahs) {
      return cached.arEd.ayahs.map((a) => ({ globalNum: a.number || 0, ar: a.text || "", ref: `${num}:${a.numberInSurah}` }));
    }
    const off = OFFLINE_SURAHS[num];
    if (off && off.ayahs) {
      const startG = OFFLINE_SURAH_START_GLOBAL[num] || 0;
      return off.ayahs.map((a, idx) => ({ globalNum: startG ? startG + idx : 0, ar: a.ar || "", ref: `${num}:${idx + 1}` }));
    }
    return [];
  }

  function renderCachedSurah(num, cachedData, offline) {
    const { arEd, trEd, bnEd, enEd } = cachedData;
    const rows = arEd.ayahs.map((a, i) => {
      const rawTr = trEd.ayahs[i]?.text || "";
      const trLine = offline && offline.ayahs[i]?.tr_bn
        ? offline.ayahs[i].tr_bn
        : `${latinToBanglaPronunciation(rawTr)} (${rawTr})`;
      return {
        ref: `${num}:${a.numberInSurah}`,
        globalNum: a.number || 0,
        ar: a.text,
        tr: trLine,
        meaning: state.lang === "bn" ? (bnEd.ayahs[i]?.text || "") : (enEd.ayahs[i]?.text || ""),
      };
    });
    renderQuranAyahCards(rows);
  }

  async function loadSurahReader(num) {
    const box = $("quran-ayahs-box");
    const offline = OFFLINE_SURAHS[num];
    if (state.surahCache[num]) {
      renderCachedSurah(num, state.surahCache[num], offline);
      return;
    }
    if (offline) {
      const startG = OFFLINE_SURAH_START_GLOBAL[num] || 0;
      renderQuranAyahCards(
        offline.ayahs.map((a, i) => ({
          ref: `${num}:${i + 1}`,
          globalNum: startG ? startG + i : 0,
          ar: a.ar,
          tr: a.tr_bn,
          meaning: state.lang === "bn" ? a.bn : a.en,
        }))
      );
    } else if (!navigator.onLine) {
      box.innerHTML = `<div class="card card-sm" style="color:var(--text-secondary);">${escapeHtml(t("surahOfflineMsg"))}</div>`;
      return;
    } else {
      box.innerHTML = `<div class="pill">${state.lang === "bn" ? "সূরা লোড হচ্ছে..." : "Loading Surah..."}</div>`;
    }
    if (navigator.onLine) {
      try {
        const res = await fetch(`https://api.alquran.cloud/v1/surah/${num}/editions/quran-uthmani,en.transliteration,bn.bengali,en.sahih`);
        const json = await res.json();
        if (json.code === 200 && json.data && json.data.length === 4) {
          const [arEd, trEd, bnEd, enEd] = json.data;
          const packed = { arEd, trEd, bnEd, enEd };
          persistSurahToLocal(num, packed);
          renderCachedSurah(num, packed, offline);
          return;
        }
      } catch (e) {}
      if (!offline) {
        box.innerHTML = `<div class="card card-sm" style="color:var(--text-secondary);">${escapeHtml(t("surahOfflineMsg"))}</div>`;
      }
    }
  }

  function highlightAmparaChip(surahNum) {
    if (!$("ampara-surahs-grid")) return;
    $("ampara-surahs-grid").querySelectorAll(".ampara-chip").forEach((btn) => {
      btn.classList.toggle("btn-primary", Number(btn.dataset.surah) === Number(surahNum));
    });
  }

  function renderAmparaAndQaida() {
    const bn = state.lang === "bn";
    if ($("ampara-surahs-grid")) {
      const currentSurah = Number($("quran-surah-select")?.value || 1);
      const amparaList = (window.QURAN_114_SURAHS || []).filter((s) => s[0] >= 78);
      $("ampara-surahs-grid").innerHTML = amparaList
        .map(
          (s) => `<button type="button" class="btn btn-sm ampara-chip ${currentSurah === s[0] ? "btn-primary" : ""}" data-surah="${s[0]}" style="justify-content:flex-start; text-align:left;">
            <span><strong>${s[0]}.</strong> ${escapeHtml(bn ? s[1] : s[2])} <small style="opacity:0.75;">(${s[3]})</small></span>
          </button>`
        )
        .join("");
      $("ampara-surahs-grid").querySelectorAll(".ampara-chip").forEach((btn) => {
        btn.addEventListener("click", () => {
          stopQuranAudio();
          const sNum = Number(btn.dataset.surah);
          if ($("quran-surah-select")) $("quran-surah-select").value = String(sNum);
          highlightAmparaChip(sNum);
          loadSurahReader(sNum);
        });
      });
    }

    if ($("qaida-lessons-box")) {
      const letters = [
        ["ا", "আলিফ", "أَلِفْ", "1_alif.mp3"], ["ب", "বা", "بَاءْ", "2_baa.mp3"], ["ت", "তা", "تَاءْ", "3_taa.mp3"], ["ث", "ছা", "ثَاءْ", "4_thaa.mp3"],
        ["ج", "জীম", "جِيمْ", "5_jeem.mp3"], ["ح", "হা", "حَاءْ", "6_haa.mp3"], ["خ", "খা", "خَاءْ", "7_khaa.mp3"], ["د", "দাল", "دَالْ", "8_daal.mp3"],
        ["ذ", "যাল", "ذَالْ", "9_zaal.mp3"], ["ر", "রা", "رَاءْ", "10_raa.mp3"], ["ز", "যা", "زَايْ", "11_zaa.mp3"], ["س", "সীন", "سِينْ", "12_seen.mp3"],
        ["ش", "শীন", "شِينْ", "13_sheen.mp3"], ["ص", "ছোয়াদ", "صَادْ", "14_saad.mp3"], ["ض", "দোয়াদ", "ضَادْ", "15_daad.mp3"], ["ط", "তোয়া", "طَاءْ", "16_taah.mp3"],
        ["ظ", "যোয়া", "ظَاءْ", "17_zhaa.mp3"], ["ع", "আইন", "عَيْنْ", "18_ain.mp3"], ["غ", "গইন", "غَيْنْ", "19_ghain.mp3"], ["ف", "ফা", "فَاءْ", "20_faa.mp3"],
        ["ق", "ক্বফ", "قَافْ", "21_qaaf.mp3"], ["ك", "কাফ", "كَافْ", "22_kaaf.mp3"], ["ل", "লাম", "لَامْ", "23_laam.mp3"], ["م", "মীম", "مِيمْ", "24_meem.mp3"],
        ["ن", "নূন", "نُونْ", "25_noon.mp3"], ["و", "ওয়াও", "وَاوْ", "27_waw.mp3"], ["ه", "হা", "هَاءْ", "26_haah.mp3"], ["ء", "হামযাহ", "هَمْزَةْ", "28_hamzah.mp3"],
        ["ي", "ইয়া", "يَاءْ", "30_yaa.mp3"],
      ];
      const qaidaBase = "https://cdn.jsdelivr.net/gh/adnan/Arabic-Alphabet@master/sounds/";
      const wbwBase = "https://audio.qurancdn.com/wbw/";
      const qariWordsBtn = (ar, labelBn, wbwPath) =>
        `<button type="button" class="btn btn-sm qaida-speak-btn" data-ar="${ar}" data-mp3="${wbwBase}${wbwPath}" style="font-size:1.05rem;">${ar} <small style="opacity:0.8;">(${labelBn})</small></button>`;
      const lessons = [
        {
          title: bn ? "পৃষ্ঠা ১: আরবি ২৯টি মূল হরফ (ক্লিক করে শুনুন)" : "Page 1: 29 Arabic Letters (Tap to Listen)",
          html: `<div style="display:flex; flex-wrap:wrap; gap:6px;">${letters
            .map(
              ([ar, label, speak, mp3]) => `<button type="button" class="btn btn-sm qaida-speak-btn" data-ar="${speak}" data-mp3="${qaidaBase}${mp3}" style="min-width:68px; font-family:'Amiri',serif; font-size:1.12rem;">${ar} <small style="font-family:inherit; font-size:0.74rem; opacity:0.85;">${label}</small></button>`
            )
            .join("")}</div>`,
        },
        {
          title: bn ? "পৃষ্ঠা ২: যুক্তাক্ষর (মুরাক্কাবাত) ও বিসমিল্লাহ পাঠ — ক্বারীর কণ্ঠে" : "Page 2: Compound Letters & Bismillah Words (Qari Voice)",
          html: `<div style="display:flex; flex-wrap:wrap; gap:8px;">
            ${qariWordsBtn("بِسْمِ", "বিসমি", "001_001_001.mp3")}
            ${qariWordsBtn("ٱللَّهِ", "আল্লাহি", "001_001_002.mp3")}
            ${qariWordsBtn("ٱلرَّحْمَـٰنِ", "আর-রাহমানি", "001_001_003.mp3")}
            ${qariWordsBtn("ٱلرَّحِيمِ", "আর-রাহীম", "001_001_004.mp3")}
            ${qariWordsBtn("الٓمٓ", "আলিফ-লাম-মীম", "002_001_001.mp3")}
          </div>`,
        },
        {
          title: bn ? "পৃষ্ঠা ৩: হরকত (যবর বَ, যের بِ, পেশ بُ) — শব্দ অনুশীলন" : "Page 3: Harakat (Fatha, Kasra, Damma) Word Practice",
          html: `<div style="display:flex; flex-wrap:wrap; gap:8px;">
            ${qariWordsBtn("ٱلْحَمْدُ", "আলহামদু", "001_002_001.mp3")}
            ${qariWordsBtn("لِلَّهِ", "লিল্লাহি", "001_002_002.mp3")}
            ${qariWordsBtn("قَالَ", "ক্বালা", "002_030_002.mp3")}
            ${qariWordsBtn("أَعْلَمُ", "আ'লামু", "002_030_027.mp3")}
            ${qariWordsBtn("ذَٰلِكَ", "যালিকা", "002_002_001.mp3")}
          </div>`,
        },
        {
          title: bn ? "পৃষ্ঠা ৪: তানভীন (بً بٍ بٌ), সাকিন (أَبْ) ও ক্বলক্বলা অনুশীলন" : "Page 4: Tanwin, Sukun & Qalqalah Practice",
          html: `<div style="display:flex; flex-wrap:wrap; gap:8px;">
            ${qariWordsBtn("أَحَدٌ", "আহাদুন — পেশ তানভীন", "112_001_004.mp3")}
            ${qariWordsBtn("غَاسِقٍ", "গাসিক্বিন — যের তানভীন", "113_003_003.mp3")}
            ${qariWordsBtn("حَاسِدٍ", "হাসিদিন — যের তানভীন", "113_005_003.mp3")}
            ${qariWordsBtn("نَارًا", "নারান — যবর তানভীন", "111_003_002.mp3")}
            ${qariWordsBtn("لَمْ", "লাম — সাকিন", "112_003_001.mp3")}
            ${qariWordsBtn("يَلِدْ", "ইয়ালিদ — ক্বলক্বলা", "112_003_002.mp3")}
            ${qariWordsBtn("يُولَدْ", "ইউলাদ — ক্বলক্বলা", "112_003_004.mp3")}
          </div>`,
        },
        {
          title: bn ? "পৃষ্ঠা ৫: তাশদীদ (رَبِّ), গুন্নাহ ও মাদ্দ (দীর্ঘ টান)" : "Page 5: Shaddah, Ghunnah & Madd Practice",
          html: `<div style="display:flex; flex-wrap:wrap; gap:8px;">
            ${qariWordsBtn("رَبِّ", "রাব্বি — তাশদীদ", "001_002_003.mp3")}
            ${qariWordsBtn("إِيَّاكَ", "ইয়্যাকা — তাশদীদ", "001_005_001.mp3")}
            ${qariWordsBtn("ٱلنَّاسِ", "আন-নাস — ওয়াজিব গুন্নাহ", "114_001_004.mp3")}
            ${qariWordsBtn("تَبَّتْ", "তাব্বাত — তাশদীদ", "111_001_001.mp3")}
            ${qariWordsBtn("نَسْتَعِينُ", "নাসতাঈন — মাদ্দ", "001_005_004.mp3")}
            ${qariWordsBtn("ٱلْمُسْتَقِيمَ", "আল-মুস্তাকীম — মাদ্দ", "001_006_003.mp3")}
          </div>`,
        },
        {
          title: bn ? "পৃষ্ঠা ৬: সূরা ফাতিহা ও ক্বলক্বলার কুলিমা — শব্দে শব্দে অনুশীলন" : "Page 6: Surah Al-Fatihah Word-by-Word Recitation",
          html: `<div style="display:flex; flex-wrap:wrap; gap:8px;">
            ${qariWordsBtn("مَـٰلِكِ", "মালিকি", "001_004_001.mp3")}
            ${qariWordsBtn("يَوْمِ", "ইয়াওমি", "001_004_002.mp3")}
            ${qariWordsBtn("ٱلدِّينِ", "আদ্দীন", "001_004_003.mp3")}
            ${qariWordsBtn("نَعْبُدُ", "না'বুদু", "001_005_002.mp3")}
            ${qariWordsBtn("ٱهْدِنَا", "ইহদিনা", "001_006_001.mp3")}
            ${qariWordsBtn("ٱلصِّرَٰطَ", "আস-সিরাত", "001_006_002.mp3")}
            ${qariWordsBtn("ٱلصَّمَدُ", "আস-সামাদ", "112_002_002.mp3")}
          </div>`,
        },
      ];
      $("qaida-lessons-box").innerHTML = lessons
        .map(
          (l) => `<article class="card card-sm stack-sm" style="background:var(--bg-subtle);">
            <strong>${l.title}</strong>
            ${l.html}
          </article>`
        )
        .join("");
      $("qaida-lessons-box").querySelectorAll(".qaida-speak-btn").forEach((btn) => {
        btn.addEventListener("click", () => playQaidaAudio(btn.dataset.mp3 || ""));
      });
    }
  }

  function setQuranMode(mode, isUserAction = false) {
    if (isUserAction && state.quranMode !== mode) {
      stopQuranAudio();
    }
    state.quranMode = mode;
    document.querySelectorAll(".quran-mode-btn").forEach((b) => {
      const active = b.dataset.qmode === mode;
      b.classList.toggle("active", active);
      b.classList.toggle("btn-primary", active);
    });
    if ($("ampara-surahs-grid")) {
      $("ampara-surahs-grid").style.display = mode === "ampara" ? "grid" : "none";
      $("ampara-surahs-grid").classList.toggle("hidden", mode !== "ampara");
    }
    if ($("qaida-lessons-box")) $("qaida-lessons-box").classList.toggle("hidden", mode !== "qaida");
    if ($("quran-ayahs-box")) $("quran-ayahs-box").classList.toggle("hidden", mode === "qaida");
    if (mode === "ampara") {
      const cur = Number($("quran-surah-select")?.value || 1);
      if (cur < 78) {
        if ($("quran-surah-select")) $("quran-surah-select").value = "78";
        highlightAmparaChip(78);
        loadSurahReader(78);
      } else {
        highlightAmparaChip(cur);
      }
    }
  }

  function renderHistoryAndZakat(skipFetch = false) {
    const histBn = [
      "<strong>মিরাজের উপহার:</strong> হিজরতের পূর্বে মিরাজের রজনীতে আল্লাহ সরাসরি রাসূলুল্লাহ (সা.)-কে প্রতিদিন ৫ ওয়াক্ত সালাতের বিধান দান করেন।",
      "<strong>জামাত ও তাকবীরে উলা:</strong> মসজিদে প্রথম কাতারে ইমামের তাকবীরে তাহরিমার সাথে যুক্ত হওয়া মুমিনের অন্তরের একনিষ্ঠতার প্রমাণ।",
      "<strong>মুহাসাবা ও ধারাবাহিকতা:</strong> হযরত উমর (রা.) বলেছেন, 'হিসাব নেওয়ার আগেই নিজেদের হিসাব নাও।' প্রতিদিন নামাজ ও আমলের হিসাব রাখলে ঈমান সতেজ থাকে।",
    ];
    const histEn = [
      "<strong>Gift of Al-Isra wal-Mi'raj:</strong> Five daily prayers were directly gifted to the Prophet (PBUH) during the Night Journey as the core pillar after Tawhid.",
      "<strong>Congregation & Takbir-e-Ula:</strong> Joining the Imam at the opening Takbir demonstrates eagerness and sincerity in worship.",
      "<strong>Daily Muhasaba:</strong> Holding oneself accountable daily strengthens consistency and purifies the heart.",
    ];
    $("salah-history-body").innerHTML = (state.lang === "bn" ? histBn : histEn)
      .map((p) => `<div class="card card-sm" style="background:var(--bg-subtle);">${p}</div>`)
      .join("");

    const calcZakat = () => {
      const cash = Number($("z-cash").value || 0);
      const gold = Number($("z-gold").value || 0);
      const biz = Number($("z-biz").value || 0);
      const debt = Number($("z-debt").value || 0);
      const nisab = Number($("z-nisab").value || 0);
      const net = Math.max(0, cash + gold + biz - debt);
      const due = net >= nisab && nisab > 0 ? Math.round(net * 0.025) : 0;
      $("zakat-result").textContent =
        state.lang === "bn"
          ? `নিট সম্পদ: ${net.toLocaleString()}৳ • প্রদেয় যাকাত (২.৫%): ${due.toLocaleString()}৳`
          : `Net Wealth: ${net.toLocaleString()} BDT • Zakat Due (2.5%): ${due.toLocaleString()} BDT`;
    };
    document.querySelectorAll(".zakat-in").forEach((inp) => {
      inp.oninput = (e) => {
        if (inp.id === "z-nisab" && e && e.isTrusted) {
          nisabManuallyEdited = true;
        }
        calcZakat();
      };
    });
    calcZakat();
    if (!skipFetch || !state.zakatLive) {
      loadLiveZakatNisab(false);
    } else if (state.zakatLive) {
      const data = state.zakatLive;
      const statusEl = $("zakat-live-status");
      if (statusEl) {
        statusEl.textContent = state.lang === "bn"
          ? `${data.live ? "লাইভ বাজারদর" : "রেফারেন্স দর"} (${data.date}): রূপা ${Number(data.silver_gram_bdt).toLocaleString()}৳/গ্রাম (নিসাব: ${Number(data.silver_595g_bdt).toLocaleString()}৳) • স্বর্ণ ${Number(data.gold_gram_bdt).toLocaleString()}৳/গ্রাম (নিসাব: ${Number(data.gold_87g_bdt).toLocaleString()}৳)`
          : `${data.live ? "Live Market Rate" : "Reference Rate"} (${data.date}): Silver ${Number(data.silver_gram_bdt).toLocaleString()} BDT/g (Nisab: ${Number(data.silver_595g_bdt).toLocaleString()}) • Gold ${Number(data.gold_gram_bdt).toLocaleString()} BDT/g (Nisab: ${Number(data.gold_87g_bdt).toLocaleString()})`;
      }
    }
  }

  async function loadLiveZakatNisab(forceRefresh = false) {
    const statusEl = $("zakat-live-status");
    const bn = state.lang === "bn";
    const todayStr = new Date().toISOString().slice(0, 10);
    let data = state.zakatLive;
    if (!forceRefresh && !data) {
      try {
        const cached = JSON.parse(localStorage.getItem("ft_zakat_nisab_v1") || "null");
        if (cached && cached.fetched_day === todayStr && cached.silver_595g_bdt) {
          data = cached;
        }
      } catch (e) {}
    }
    if (forceRefresh || !data) {
      try {
        const res = await fetch(`${API_BASE}/api/zakat/nisab`);
        if (res.ok) {
          data = await res.json();
          data.fetched_day = todayStr;
          localStorage.setItem("ft_zakat_nisab_v1", JSON.stringify(data));
        }
      } catch (e) {}
    }
    if (!data) {
      if (statusEl) {
        statusEl.textContent = bn ? "অফলাইন মোড: সর্বশেষ আনুমানিক নিসাব ব্যবহৃত হচ্ছে" : "Offline mode: using last known Nisab threshold";
      }
      return;
    }
    state.zakatLive = data;
    const std = $("z-nisab-standard")?.value || "silver_595g";
    const chosenVal = std === "gold_87g" ? data.gold_87g_bdt : data.silver_595g_bdt;
    if ($("z-nisab") && chosenVal > 0 && (forceRefresh || !nisabManuallyEdited)) {
      $("z-nisab").value = String(chosenVal);
      $("z-nisab").dispatchEvent(new Event("input"));
    }
    if (statusEl) {
      statusEl.textContent = bn
        ? `${data.live ? "লাইভ বাজারদর" : "রেফারেন্স দর"} (${data.date}): রূপা ${Number(data.silver_gram_bdt).toLocaleString()}৳/গ্রাম (নিসাব: ${Number(data.silver_595g_bdt).toLocaleString()}৳) • স্বর্ণ ${Number(data.gold_gram_bdt).toLocaleString()}৳/গ্রাম (নিসাব: ${Number(data.gold_87g_bdt).toLocaleString()}৳)`
        : `${data.live ? "Live Market Rate" : "Reference Rate"} (${data.date}): Silver ${Number(data.silver_gram_bdt).toLocaleString()} BDT/g (Nisab: ${Number(data.silver_595g_bdt).toLocaleString()}) • Gold ${Number(data.gold_gram_bdt).toLocaleString()} BDT/g (Nisab: ${Number(data.gold_87g_bdt).toLocaleString()})`;
    }
  }

  function renderAvatarInto(el, avatarUrl, userName) {
    if (!el) return;
    if (avatarUrl) {
      el.innerHTML = `<img src="${escapeHtml(avatarUrl)}" alt="Profile" style="width:100%; height:100%; object-fit:cover; display:block;" />`;
    } else {
      const ch = String(userName || "S").trim().charAt(0).toUpperCase() || "S";
      el.textContent = ch;
    }
  }

  function renderProfileUI() {
    if (!state.user) return;
    const activeAvatar = state.pendingAvatarUrl !== undefined ? state.pendingAvatarUrl : (state.user.avatar_url || "");
    renderAvatarInto($("topbar-avatar-wrap"), state.user.avatar_url || "", state.user.name);
    renderAvatarInto($("banner-avatar-wrap"), state.user.avatar_url || "", state.user.name);
    if ($("topbar-profile-label")) {
      const shortName = String(state.user.name || "").split(/\s+/)[0];
      $("topbar-profile-label").textContent = shortName || t("profileLabel");
    }
    renderAvatarInto($("prof-preview-circle"), activeAvatar, state.user.name);
    if ($("prof-name") && document.activeElement !== $("prof-name")) {
      $("prof-name").value = state.user.name || "";
    }
    if ($("prof-roll") && document.activeElement !== $("prof-roll")) {
      $("prof-roll").value = state.user.roll || "";
    }
    if ($("prof-batch-pill")) {
      $("prof-batch-pill").textContent = state.user.batch_name || "";
    }
  }

  function resizeImageFileToDataUrl(file, maxDim = 160) {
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

  async function viewProtectedPdf(resId) {
    try {
      const res = await fetch(`${API_BASE}/api/resources/${resId}/download`, {
        headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error((state.lang === "bn" ? errData.error_bn || errData.error : errData.error) || "Unable to open PDF");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const win = window.open(url, "_blank", "noopener");
      if (!win) {
        const a = document.createElement("a");
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener";
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      setTimeout(() => URL.revokeObjectURL(url), 120000);
    } catch (err) {
      showToast(err.message);
    }
  }

  async function downloadProtectedPdf(resId, fileName) {
    try {
      const res = await fetch(`${API_BASE}/api/resources/${resId}/download`, {
        headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error((state.lang === "bn" ? errData.error_bn || errData.error : errData.error) || "Download failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      a.download = fileName || `resource-${resId}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderQuranTab(skipNetwork = false) {
    // All 114 Surahs selector
    const sel = $("quran-surah-select");
    if (!sel) return;
    if (!sel.options.length) {
      populateQuranSurahSelect();
    }
    if (!sel.dataset.bound) {
      sel.dataset.bound = "1";
      sel.addEventListener("change", () => {
        stopQuranAudio();
        const sNum = Number(sel.value);
        if (state.quranMode === "qaida" || (state.quranMode === "ampara" && sNum < 78)) {
          setQuranMode("surah");
        }
        highlightAmparaChip(sNum);
        loadSurahReader(sNum);
      });
    }
    if (!skipNetwork) {
      loadSurahReader(Number(sel.value || 1));
    } else {
      const num = Number(sel.value || 1);
      if (state.surahCache[num]) {
        renderCachedSurah(num, state.surahCache[num], OFFLINE_SURAHS[num]);
      } else if (OFFLINE_SURAHS[num]) {
        const offline = OFFLINE_SURAHS[num];
        const startG = OFFLINE_SURAH_START_GLOBAL[num] || 0;
        renderQuranAyahCards(
          offline.ayahs.map((a, i) => ({
            ref: `${num}:${i + 1}`,
            globalNum: startG ? startG + i : 0,
            ar: a.ar,
            tr: a.tr_bn,
            meaning: state.lang === "bn" ? a.bn : a.en,
          }))
        );
      }
    }
    renderAmparaAndQaida();
    setQuranMode(state.quranMode || "surah");
  }

  let kitabSelectedCat = "all";

  function openKitabReader(book) {
    const readerCard = $("kitab-reader-card");
    const chapBox = $("kitab-reader-chapters");
    const frame = $("kitab-reader-frame");
    const pdfBtn = $("kitab-reader-pdf-btn");
    const tabBtn = $("kitab-reader-newtab-btn");
    if (!readerCard || !book) return;
    const bn = state.lang === "bn";

    if ($("kitab-reader-title")) $("kitab-reader-title").textContent = bn ? book.title_bn : (book.title_en || book.title_bn);
    if ($("kitab-reader-author")) $("kitab-reader-author").textContent = bn ? (book.author_bn || book.source_bn || "") : (book.author_en || book.source_en || "");
    if ($("kitab-reader-close-btn")) $("kitab-reader-close-btn").textContent = bn ? "✕ রিডার বন্ধ করুন" : "✕ Close Reader";

    if (pdfBtn) {
      const dlUrl = book.apiPdfKey
        ? `${API_BASE}/api/public-kitab-pdf/${book.apiPdfKey}?dl=1`
        : (book.pdfUrl || book.altPdfUrl || book.officialPageUrl || "");
      pdfBtn.classList.toggle("hidden", !dlUrl);
      if (dlUrl) {
        pdfBtn.href = dlUrl;
        if (book.apiPdfKey) pdfBtn.setAttribute("download", `${book.apiPdfKey}.pdf`);
        else pdfBtn.removeAttribute("download");
        pdfBtn.textContent = book.officialPageUrl && !book.pdfUrl && !book.apiPdfKey
          ? (bn ? "অফিশিয়াল পাতা (ahmadullah.info)" : "Official Book Page")
          : (bn ? "PDF ডাউনলোড" : "Download PDF");
      }
    }
    if (tabBtn) {
      const streamUrl = book.apiPdfKey ? `${API_BASE}/api/public-kitab-pdf/${book.apiPdfKey}` : "";
      const openUrl = book.readerUrl || streamUrl || book.pdfUrl || "";
      tabBtn.classList.toggle("hidden", !openUrl);
      if (openUrl) {
        tabBtn.href = openUrl;
        tabBtn.textContent = bn ? "নতুন ট্যাবে খুলুন" : "Open in Tab";
      }
    }

    chapBox.classList.add("hidden");
    chapBox.innerHTML = "";
    frame.classList.add("hidden");
    frame.src = "about:blank";

    if (book.mode === "chapters" && Array.isArray(window.SLEEP_DUAS_CHAPTERS)) {
      chapBox.classList.remove("hidden");
      const infoBanner = book.infoNoteBn
        ? `<div class="card card-sm" style="background:var(--accent-gold-soft); border-color:var(--accent-gold);"><small style="color:var(--text-primary); line-height:1.55;">${escapeHtml(book.infoNoteBn)}</small></div>`
        : "";
      chapBox.innerHTML = infoBanner + window.SLEEP_DUAS_CHAPTERS.map(
        (ch) => `
        <article class="card card-sm stack-sm" style="background:var(--bg-subtle);">
          <strong>${escapeHtml(bn ? ch.title_bn : ch.title_en)}</strong>
          <p class="arabic-text" style="margin:0;">${escapeHtml(ch.ar)}</p>
          <p style="margin:0; font-size:0.9rem; color:var(--accent-primary); font-weight:500;">${escapeHtml(ch.tr)}</p>
          <p style="margin:0; font-size:0.9rem;">${escapeHtml(bn ? ch.bn : ch.en)}</p>
        </article>`
      ).join("");
    } else if (book.mode === "madani" && window.MADANI_DARAS_CONTENT) {
      const md = window.MADANI_DARAS_CONTENT;
      chapBox.classList.remove("hidden");
      chapBox.innerHTML = `
        <div class="card card-sm" style="background:var(--accent-gold-soft); border-color:var(--accent-gold);">
          <small style="color:var(--text-primary); line-height:1.5;">${escapeHtml(bn ? md.note_bn : md.note_en)}</small>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          ${(md.audios || [])
            .map((a) =>
              a.url
                ? `<button type="button" class="btn btn-sm btn-primary kitab-madani-audio-btn" data-url="${escapeHtml(a.url)}" data-title="${escapeHtml(bn ? a.title_bn : a.title_en)}">▶ ${escapeHtml(bn ? a.title_bn : a.title_en)}</button>`
                : `<a class="btn btn-sm" href="${escapeHtml(a.pageUrl || "#")}" target="_blank" rel="noopener">${escapeHtml(bn ? a.title_bn : a.title_en)}</a>`
            )
            .join("")}
        </div>
        ${(md.chapters || [])
          .map(
            (ch) => `
          <article class="card card-sm stack-sm" style="background:var(--bg-subtle);">
            <strong>${escapeHtml(bn ? ch.title_bn : ch.title_en)}</strong>
            <ul class="stack-sm" style="margin:0 0 0 18px; padding:0;">
              ${(ch.points || []).map((pt) => `<li style="color:var(--text-secondary);">${escapeHtml(pt)}</li>`).join("")}
            </ul>
          </article>`
          )
          .join("")}
      `;
      chapBox.querySelectorAll(".kitab-madani-audio-btn").forEach((b) => {
        b.addEventListener("click", () => {
          stopQuranAudio();
          quranPlayAllAbort = false;
          const sid = audioSessionSeq;
          playAudioUrlsStrict(
            [b.dataset.url],
            "duas-stop-audio-btn",
            sid,
            "দারস অডিও লোড হয়নি; ইন্টারনেট পরীক্ষা করুন।",
            "Could not load lecture audio.",
            false,
            b.dataset.title || ""
          );
        });
      });
    } else if (book.isAdminResource && book.adminResId) {
      viewProtectedPdf(book.adminResId);
      return;
    } else if (book.apiPdfKey || book.readerUrl) {
      frame.classList.remove("hidden");
      frame.src = book.apiPdfKey ? `${API_BASE}/api/public-kitab-pdf/${book.apiPdfKey}` : book.readerUrl;
    }

    readerCard.classList.remove("hidden");
    readerCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderKitabLibrary() {
    const grid = $("kitab-cards-grid");
    if (!grid) return;
    const bn = state.lang === "bn";
    const query = ($("kitab-search-input")?.value || "").trim().toLowerCase();

    const adminKitabs = (state.resources || [])
      .filter((r) => r.resource_type === "kitab")
      .map((r) => ({
        id: `adm-k-${r.id}`,
        adminResId: r.id,
        isAdminResource: true,
        category: "aqeedah",
        mode: r.file_name ? "admin_pdf" : "text",
        featured: true,
        title_bn: r.title_bn,
        title_en: r.title_en || r.title_bn,
        author_bn: r.content_text || (bn ? "উস্তাদ / অ্যাডমিন কর্তৃক যুক্ত কিতাব" : "Added by Ustad / Admin"),
        author_en: r.content_text || "Added by Ustad / Admin",
        source_bn: r.file_name || (bn ? "অ্যাডমিন কিতাব" : "Admin Kitab"),
        source_en: r.file_name || "Admin Kitab",
      }));

    const allBooks = [...adminKitabs, ...(Array.isArray(window.KITAB_LIBRARY) ? window.KITAB_LIBRARY : [])];
    const filtered = allBooks.filter((b) => {
      if (kitabSelectedCat !== "all" && b.category !== kitabSelectedCat) return false;
      if (!query) return true;
      const hay = `${b.title_bn || ""} ${b.title_en || ""} ${b.author_bn || ""} ${b.author_en || ""} ${b.source_bn || ""}`.toLowerCase();
      return hay.includes(query);
    });

    const catLabels = {
      ahmadullah: bn ? "শায়খ আহমাদুল্লাহ" : "Shaykh Ahmadullah",
      dua: bn ? "দোয়া ও যিকির" : "Dua & Dhikr",
      sirah: bn ? "সীরাত" : "Seerah",
      tib: bn ? "তিব্বে নববী" : "Tibbe Nabawi",
      aqeedah: bn ? "আক্বীদাহ ও দারস" : "Aqeedah & Dars",
      fiqh: bn ? "তাফসীর/হাদীস/ফিকহ" : "Tafsir/Hadith",
    };

    if ($("kitab-count-pill")) {
      $("kitab-count-pill").textContent = bn ? `${filtered.length}টি কিতাব` : `${filtered.length} Books`;
    }

    grid.innerHTML = filtered.length
      ? filtered
          .map(
            (b) => `
          <article class="kitab-card ${b.featured ? "featured" : ""}">
            <div class="stack-sm">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
                <span class="pill ${b.featured ? "gold" : "success"}">${escapeHtml(catLabels[b.category] || (bn ? "কিতাব" : "Book"))}</span>
                <span class="brand-subtitle" style="font-size:0.74rem;">${b.mode === "chapters" ? (bn ? "অফলাইন পাঠ্য" : "Offline Text") : b.mode === "madani" ? (bn ? "দারস ও অডিও" : "Text + Audio") : "PDF"}</span>
              </div>
              <strong style="font-size:0.98rem; line-height:1.35;">${escapeHtml(bn ? b.title_bn : (b.title_en || b.title_bn))}</strong>
              <div class="brand-subtitle" style="font-size:0.82rem;">${escapeHtml(bn ? (b.author_bn || "") : (b.author_en || b.author_bn || ""))}</div>
              <small style="color:var(--text-muted); font-size:0.76rem;">${escapeHtml(bn ? (b.source_bn || "") : (b.source_en || b.source_bn || ""))}</small>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
              <button type="button" class="btn btn-sm btn-primary open-kitab-btn" data-kid="${escapeHtml(b.id)}">${bn ? "এখনই পড়ুন" : "Read Now"}</button>
              ${b.apiPdfKey
                ? `<a class="btn btn-sm" href="${escapeHtml(`${API_BASE}/api/public-kitab-pdf/${b.apiPdfKey}?dl=1`)}" download="${escapeHtml(`${b.apiPdfKey}.pdf`)}">${bn ? "PDF ডাউনলোড" : "PDF"}</a>`
                : (b.pdfUrl ? `<a class="btn btn-sm" href="${escapeHtml(b.pdfUrl)}" target="_blank" rel="noopener">PDF</a>` : "")}
            </div>
          </article>`
          )
          .join("")
      : `<p class="brand-subtitle" style="margin:0;">${bn ? "কোনো কিতাব পাওয়া যায়নি।" : "No matching books found."}</p>`;

    grid.querySelectorAll(".open-kitab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const book = allBooks.find((x) => x.id === btn.dataset.kid);
        if (book) openKitabReader(book);
      });
    });
  }

  function renderLibraryTab(skipNetwork = false) {
    renderHistoryAndZakat(skipNetwork);
    renderKitabLibrary();

    // Duas
    $("duas-list").innerHTML = state.duas
      .map(
        (d, idx) => `
      <article class="card card-sm stack-sm">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong>${escapeHtml(state.lang === "bn" ? d.title_bn : d.title_en)}</strong>
          <span class="pill gold">${escapeHtml(state.lang === "bn" ? d.when_bn : d.when_en)}</span>
        </div>
        <p class="arabic-text" style="margin:0;">${escapeHtml(d.arabic_text)}</p>
        <p style="margin:0; font-size:0.9rem; color:var(--text-secondary);">${escapeHtml(d.transliteration_bn)}</p>
        <p style="margin:0; font-size:0.9rem;">${escapeHtml(state.lang === "bn" ? d.meaning_bn : d.meaning_en)}</p>
        <div>
          <button type="button" class="btn btn-sm play-dua-btn" data-dua-idx="${idx}">${t("listenBtn")}</button>
        </div>
      </article>`
      )
      .join("");

    $("duas-list").querySelectorAll(".play-dua-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.duaIdx || 0);
        speakDua(state.duas[idx], idx);
      });
    });

    // Dedicated Quizzes Card (Notices are rendered strictly in Forum only)
    const quizResources = state.resources.filter((r) => r.quiz_id);
    if ($("quizzes-count-pill")) $("quizzes-count-pill").textContent = String(quizResources.length);
    if ($("quizzes-list")) {
      $("quizzes-list").innerHTML = quizResources.length
        ? quizResources
            .map(
              (r) => `
          <article class="card card-sm stack-sm" style="background:var(--bg-subtle);">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
              <strong>${escapeHtml(state.lang === "bn" ? (r.quiz_title_bn || r.title_bn) : (r.quiz_title_en || r.title_en))}</strong>
              <span class="pill success">${r.question_count} ${t("questionsUnit")}</span>
            </div>
            <small style="color:var(--text-secondary);">${escapeHtml(state.lang === "bn" ? r.title_bn : r.title_en)}</small>
            <div>
              <button type="button" class="btn btn-sm btn-primary start-quiz-btn" data-quiz-id="${r.quiz_id}">${t("startQuiz")} (${r.question_count})</button>
            </div>
          </article>`
            )
            .join("")
        : `<p style="margin:0; color:var(--text-muted);">${t("noQuizzesMsg")}</p>`;
      $("quizzes-list").querySelectorAll(".start-quiz-btn").forEach((btn) => {
        btn.addEventListener("click", () => startQuiz(Number(btn.dataset.quizId)));
      });
    }

    // Dedicated Teacher PDFs & Study Notes Card
    if ($("pdfs-count-pill")) $("pdfs-count-pill").textContent = String(state.resources.length);
    if ($("pdfs-list")) {
      $("pdfs-list").innerHTML = state.resources.length
        ? state.resources
            .map((r) => {
              const viewBtn = r.file_name
                ? `<button type="button" class="btn btn-sm btn-primary view-pdf-btn" data-res-id="${r.id}">${t("viewPdfBtn")}</button>`
                : "";
              const dlBtn = r.file_name
                ? `<button type="button" class="btn btn-sm download-pdf-btn" data-res-id="${r.id}" data-fname="${escapeHtml(r.file_name)}">${t("downloadPdf")}</button>`
                : "";
              return `
          <article class="card card-sm stack-sm">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
              <strong>${escapeHtml(state.lang === "bn" ? r.title_bn : r.title_en)}</strong>
              <span class="pill">${escapeHtml((r.resource_type || "pdf").toUpperCase())}</span>
            </div>
            ${r.content_text ? `<p style="margin:0; white-space:pre-line; color:var(--text-secondary);">${escapeHtml(r.content_text)}</p>` : ""}
            <div style="display:flex; gap:8px; flex-wrap:wrap;">${viewBtn}${dlBtn}</div>
          </article>`;
            })
            .join("")
        : `<p style="margin:0; color:var(--text-muted);">${t("noPdfsMsg")}</p>`;

      $("pdfs-list").querySelectorAll(".view-pdf-btn").forEach((btn) => {
        btn.addEventListener("click", () => viewProtectedPdf(Number(btn.dataset.resId)));
      });
      $("pdfs-list").querySelectorAll(".download-pdf-btn").forEach((btn) => {
        btn.addEventListener("click", () => downloadProtectedPdf(Number(btn.dataset.resId), btn.dataset.fname));
      });
    }
  }

  async function startQuiz(quizId) {
    try {
      const res = await api(`/api/quizzes/${quizId}`);
      state.activeQuiz = res;
      state.quizAnswers = {};
      renderQuizRunner();
      $("quiz-runner-card").classList.remove("hidden");
      $("quiz-runner-card").scrollIntoView({ behavior: "smooth" });
    } catch (e) {
      showToast(e.message);
    }
  }

  function renderQuizRunner(result = null) {
    const card = $("quiz-runner-card");
    if (!state.activeQuiz) return;
    const { quiz, questions, attempts } = state.activeQuiz;
    if (result) {
      card.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <h3 style="margin:0;">${escapeHtml(state.lang === "bn" ? quiz.title_bn : quiz.title_en)}</h3>
          <button type="button" class="btn btn-sm" id="close-quiz-btn" aria-label="Close quiz">✕</button>
        </div>
        <div class="pill success" style="font-size:1.1rem; padding:10px 16px;">
          ${t("quizScoreLabel")}: ${result.score} / ${result.total_questions} (${result.percentage}%)
        </div>
        <div class="stack-sm">
          ${result.review
            .map(
              (r, i) => `
            <div class="card card-sm stack-sm" style="border-color:${r.is_correct ? "var(--accent-primary)" : "var(--status-danger)"};">
              <strong>${i + 1}. ${escapeHtml(state.lang === "bn" ? r.question_bn : r.question_en)}</strong>
              <div>${r.is_correct ? t("quizCorrect") : `${t("quizIncorrectPrefix")}: ${escapeHtml(r.options[r.correct_index] || "")}`}</div>
              ${(() => {
                const expText = state.lang === "bn" ? (r.explanation_bn || r.explanation_en) : (r.explanation_en || r.explanation_bn);
                return expText ? `<small style="color:var(--text-muted);">${escapeHtml(expText)}</small>` : "";
              })()}
            </div>`
            )
            .join("")}
        </div>
      `;
      $("close-quiz-btn").addEventListener("click", () => card.classList.add("hidden"));
      return;
    }

    const prevBest = attempts && attempts.length ? `${t("quizLastLabel")}: ${attempts[0].score}/${attempts[0].total_questions}` : "";
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <h3 style="margin:0;">${escapeHtml(state.lang === "bn" ? quiz.title_bn : quiz.title_en)} (${questions.length})</h3>
        <div style="display:flex; gap:8px; align-items:center;">
          ${prevBest ? `<span class="pill gold">${prevBest}</span>` : ""}
          <button type="button" class="btn btn-sm" id="close-quiz-btn" aria-label="Close quiz">✕</button>
        </div>
      </div>
      <div class="stack-md" id="quiz-questions-wrap">
        ${questions
          .map(
            (q, i) => `
          <div class="card card-sm stack-sm">
            <strong>${i + 1}. ${escapeHtml(state.lang === "bn" ? q.question_bn : q.question_en)}</strong>
            <div class="stack-sm">
              ${q.options
                .map(
                  (opt, oi) => `
                <label style="display:flex; align-items:center; gap:8px; cursor:pointer; min-height:36px;">
                  <input type="radio" name="q_${q.id}" value="${oi}" ${state.quizAnswers[q.id] === oi ? "checked" : ""} />
                  <span>${escapeHtml(opt)}</span>
                </label>`
                )
                .join("")}
            </div>
          </div>`
          )
          .join("")}
      </div>
      <div>
        <button type="button" class="btn btn-primary" id="submit-quiz-btn">${t("submitQuiz")}</button>
      </div>
    `;
    $("close-quiz-btn").addEventListener("click", () => card.classList.add("hidden"));
    card.querySelectorAll('input[type="radio"]').forEach((inp) => {
      inp.addEventListener("change", () => {
        const qid = Number(inp.name.replace("q_", ""));
        state.quizAnswers[qid] = Number(inp.value);
      });
    });
    $("submit-quiz-btn").addEventListener("click", async () => {
      try {
        const res = await api(`/api/quizzes/${quiz.id}/submit`, {
          method: "POST",
          body: { answers: state.quizAnswers },
        });
        renderQuizRunner(res);
      } catch (e) {
        showToast(e.message);
      }
    });
  }

  function renderCommunityTab() {
    $("notices-list").innerHTML = state.notices.length
      ? state.notices
          .map(
            (n) => `
      <div class="card card-sm stack-sm" style="background:var(--accent-gold-soft);">
        <strong>${escapeHtml(state.lang === "bn" ? n.title_bn : n.title_en)}</strong>
        <p style="margin:0;">${escapeHtml(state.lang === "bn" ? n.body_bn : n.body_en)}</p>
        <small style="color:var(--text-muted);">${escapeHtml(n.created_at)}</small>
      </div>`
          )
          .join("")
      : `<p class="brand-subtitle" style="margin:0;">${t("noNoticesMsg")}</p>`;

    $("feedback-list").innerHTML = state.feedback.length
      ? state.feedback
          .map(
            (f) => `
      <div class="card card-sm stack-sm" style="background:var(--accent-primary-soft);">
        <strong>${escapeHtml(f.admin_name)}</strong>
        <p style="margin:0;">${escapeHtml(f.message)}</p>
        <small style="color:var(--text-muted);">${escapeHtml(f.created_at)}</small>
      </div>`
          )
          .join("")
      : `<p class="brand-subtitle" style="margin:0;">${state.lang === "bn" ? "উস্তাদের কোনো ব্যক্তিগত পরামর্শ এলে এখানে দেখাবে।" : "Personal Ustad feedback appears here."}</p>`;

    $("leaderboard-list").innerHTML = state.leaderboard.length
      ? state.leaderboard
          .map(
            (u, idx) => `
      <div class="card card-sm" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <div><strong>#${idx + 1} ${escapeHtml(u.name)}</strong> <span class="brand-subtitle">(${state.lang === "bn" ? "রোল" : "Roll"}: ${escapeHtml(u.roll)})</span></div>
        <span class="pill success">${u.takbir_count} ${t("takbirUnit")} • ${u.checklist_count} ${t("deedsUnit")}</span>
      </div>`
          )
          .join("")
      : `<p class="brand-subtitle" style="margin:0;">${state.lang === "bn" ? "ব্যাচের র‍্যাংকিং ডেটা লোড হচ্ছে..." : "Loading batch rankings..."}</p>`;

    if ($("rank-batch-summary")) {
      const bn = state.lang === "bn";
      const totalTak = state.prayerLogs.filter((r) => r.got_first_takbir === 1).length;
      const bName = state.user?.batch_name || (bn ? "আমার ব্যাচ" : "My Batch");
      $("rank-batch-summary").innerHTML = `
        <span><strong>${escapeHtml(bName)}</strong> • ${bn ? "অংশগ্রহণকারী" : "Participants"}: ${state.leaderboard.length || 1}</span>
        <span class="pill gold">${bn ? "আমার তাকবীর" : "My Takbir"}: ${totalTak}/200</span>
      `;
    }

    $("qa-list").innerHTML = state.qa.length
      ? state.qa
          .map(
            (q) => `
      <article class="card card-sm stack-sm">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <strong>${escapeHtml(q.title)}</strong>
          ${
            q.answer_text
              ? q.scholar_verified
                ? `<span class="pill success">✓ ${t("scholarVerified")}</span>`
                : `<span class="pill gold">${t("answeredBadge")}</span>`
              : `<span class="pill warn">${t("pendingAnswer")}</span>`
          }
        </div>
        <p style="margin:0; color:var(--text-secondary);">${escapeHtml(q.question_text)}</p>
        <small style="color:var(--text-muted);">${escapeHtml(q.student_name)} • ${escapeHtml(q.batch_name)}</small>
        ${
          q.answer_text
            ? `<div class="card card-sm" style="background:var(--bg-subtle);">
                 <strong>${escapeHtml(q.answered_by)}:</strong> ${escapeHtml(q.answer_text)}
               </div>`
            : ""
        }
      </article>`
          )
          .join("")
      : `<p class="brand-subtitle" style="margin:0;">${state.lang === "bn" ? "এখনো কোনো প্রশ্ন করা হয়নি — উপরের ফর্ম থেকে প্রশ্ন পাঠান।" : "No questions yet — ask your Ustad above."}</p>`;

    const pt = state.user?.prayer_times || {};
    $("pt-fajr").value = pt.fajr || "05:15";
    $("pt-dhuhr").value = pt.dhuhr || "13:15";
    $("pt-asr").value = pt.asr || "16:15";
    $("pt-maghrib").value = pt.maghrib || "17:25";
    $("pt-isha").value = pt.isha || "19:30";
  }

  function getDeviceId() {
    let did = localStorage.getItem("ft_device_id");
    if (!did) {
      did =
        window.crypto && typeof window.crypto.randomUUID === "function"
          ? window.crypto.randomUUID()
          : `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem("ft_device_id", did);
    }
    return did;
  }

  function getAttendanceLocationIfRequired() {
    const pol = state.attendancePolicy || {};
    if (!pol.location_required) {
      return Promise.resolve({});
    }
    const bn = state.lang === "bn";
    if (!navigator.geolocation) {
      return Promise.reject(
        new Error(
          bn
            ? "ক্লাসরুম লোকেশন যাচাইয়ের জন্য GPS সমর্থিত ব্রাউজার প্রয়োজন।"
            : "GPS geolocation is required for classroom attendance.",
        ),
      );
    }
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        (pos) =>
          resolve({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
          }),
        () =>
          reject(
            new Error(
              bn
                ? "হাজিরা দিতে ডিভাইসের Location (GPS) চালু করে অনুমতি দিন।"
                : "Please enable Location (GPS) permission to mark attendance.",
            ),
          ),
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 },
      );
    });
  }

  function renderClassAttendanceCard() {
    const pill = $("class-att-status-pill");
    const modePill = $("class-att-mode-pill");
    const detail = $("class-att-detail");
    const policyHint = $("class-att-policy-hint");
    const codeInput = $("att-access-code");
    const toggleBtn = $("btn-att-toggle-code");
    const bn = state.lang === "bn";
    const att = state.attendance;
    const pol = state.attendancePolicy || {};
    if (!pill || !detail) return;
    if (modePill) {
      if (state.attendanceSessionActive) {
        modePill.className = "pill gold";
        modePill.textContent = bn ? "ক্লাস পিন সক্রিয়" : "PIN Mode Active";
      } else if (pol.require_active_session) {
        modePill.className = "pill warn";
        modePill.textContent = bn ? "সেশন বন্ধ" : "Session Closed";
      } else {
        modePill.className = "pill success";
        modePill.textContent = bn ? "স্বয়ংক্রিয় ১-ট্যাপ" : "Auto 1-Tap";
      }
    }
    if (codeInput) {
      if (state.attendanceSessionActive || pol.require_active_session) {
        codeInput.classList.remove("hidden");
        codeInput.placeholder = bn ? "ক্লাস পিন (যেমন: 4821)" : "Classroom PIN (e.g. 4821)";
      } else if (!codeInput.value.trim()) {
        codeInput.classList.add("hidden");
      }
    }
    if ($("btn-att-checkin")) {
      $("btn-att-checkin").disabled = Boolean(att && att.check_in_at);
    }
    if ($("btn-att-checkout")) {
      $("btn-att-checkout").disabled = !att || !att.check_in_at || Boolean(att.check_out_at);
    }
    if (toggleBtn) {
      toggleBtn.classList.toggle("hidden", state.attendanceSessionActive || Boolean(pol.require_active_session));
      toggleBtn.textContent = bn ? "পিন থাকলে দিন" : "Have PIN?";
    }
    if (policyHint) {
      const badges = [];
      if (state.attendanceSessionExpiresAt) {
        const expTime = escapeHtml(state.attendanceSessionExpiresAt.slice(11, 16));
        badges.push(`${UI_ICONS.clock} ${bn ? `মেয়াদ: ${expTime}` : `Exp: ${expTime}`}`);
      }
      if (pol.location_required) {
        badges.push(`${UI_ICONS.pin} ${bn ? `GPS সীমানা (${pol.radius_m || 50}মিঃ)` : `GPS Geofence (${pol.radius_m || 50}m)`}`);
      }
      if (pol.ip_required) {
        badges.push(`${UI_ICONS.wifi} ${bn ? "ক্লাস ওয়াই-ফাই" : "Classroom Wi-Fi"}`);
      }
      if (pol.require_device_lock) {
        badges.push(`${UI_ICONS.device} ${bn ? "ডিভাইস লক" : "Device Lock"}`);
      }
      policyHint.innerHTML = badges.join(" • ");
      policyHint.classList.toggle("hidden", badges.length === 0);
    }
    if (!att) {
      pill.className = "pill";
      pill.textContent = bn ? "আজ এখনো প্রবেশ করেননি" : "Not Checked In";
      if (state.attendanceSessionActive) {
        detail.textContent = bn
          ? "শিক্ষকের দেওয়া ক্লাস পিন লিখে Check-In ও ক্লাস শেষে Check-Out করুন।"
          : "Enter classroom PIN to Check-In and Check-Out.";
      } else if (pol.require_active_session) {
        detail.textContent = bn
          ? "এই মুহূর্তে ক্লাস সেশন বন্ধ আছে; শিক্ষক ক্লাস শুরু করে পিন দিলে হাজিরা দিতে পারবেন।"
          : "Classroom session is closed; wait for teacher to open session.";
      } else {
        detail.textContent = bn
          ? "স্বয়ংক্রিয় হাজিরা চালু: সরাসরি 'ক্লাসে প্রবেশ (Check-In)' বাটনে ট্যাপ করুন।"
          : "Auto Attendance: Just tap Check-In when class starts.";
      }
      return;
    }
    const distInfo =
      att.check_in_distance_m !== null && att.check_in_distance_m !== undefined
        ? ` • ${UI_ICONS.pin} ${Math.round(Number(att.check_in_distance_m))}m`
        : "";
    if (att.check_out_at) {
      pill.className = "pill success";
      pill.textContent = bn ? "হাজিরা সম্পন্ন" : "Completed";
      detail.innerHTML = `${bn ? "প্রবেশ" : "In"}: ${escapeHtml(att.check_in_at)} • ${bn ? "প্রস্থান" : "Out"}: ${escapeHtml(att.check_out_at)}${distInfo}`;
    } else {
      pill.className = "pill gold";
      pill.textContent = bn ? "ক্লাসে উপস্থিত" : "Checked In";
      detail.innerHTML = `${bn ? "প্রবেশ সময়" : "Checked In"}: ${escapeHtml(att.check_in_at)}${distInfo} (${bn ? "ক্লাস শেষে প্রস্থান চাপুন" : "Tap Check-Out after class"})`;
    }
  }

  async function loadTodayAttendance() {
    try {
      const res = await api("/api/attendance/today");
      state.attendance = res.attendance || null;
      state.attendanceSessionActive = !!res.active_session_exists;
      state.attendanceSessionExpiresAt = res.session_expires_at || "";
      if (res.policy) state.attendancePolicy = res.policy;
      renderClassAttendanceCard();
    } catch (e) {}
  }

  function renderAll(skipNetwork = false) {
    renderProfileUI();
    renderBanner();
    renderTakbirTab();
    renderClassAttendanceCard();
    renderChecklistTab();
    renderQuranTab(skipNetwork);
    renderLibraryTab(skipNetwork);
    renderCommunityTab();
  }

  async function refreshLibraryData(showFeedback = false) {
    if (!state.token || !navigator.onLine) return;
    try {
      const [resRes, noticesRes, duasRes, fbRes] = await Promise.all([
        api("/api/resources"),
        api("/api/notices"),
        api("/api/duas"),
        api("/api/feedback"),
      ]);
      state.resources = resRes.resources || [];
      state.notices = noticesRes.notices || [];
      state.duas = duasRes.duas || [];
      state.feedback = fbRes.feedback || [];
      saveOfflineCache();
      renderLibraryTab();
      renderCommunityTab();
      if (showFeedback) showToast(t("pdfSavedFallback") || "Synced");
    } catch (e) {}
  }

  async function refreshPrayersOnly() {
    try {
      const p = await api("/api/prayers");
      state.prayerLogs = p.logs || [];
      state.prayerStats = p.stats || state.prayerStats;
      saveOfflineCache();
      renderTakbirTab();
    } catch (e) {}
  }

  async function loadAllData() {
    const [meRes, prayersRes, itemsRes, clRes, exRes, duasRes, resRes, noticesRes, fbRes, qaRes, lbRes, attRes] =
      await Promise.all([
        api("/api/me"),
        api("/api/prayers"),
        api("/api/checklist/items"),
        api("/api/checklist"),
        api("/api/extras"),
        api("/api/duas"),
        api("/api/resources"),
        api("/api/notices"),
        api("/api/feedback"),
        api("/api/qa"),
        api("/api/leaderboard"),
        api("/api/attendance/today").catch(() => ({ attendance: null })),
      ]);
    state.user = meRes.user;
    state.prayerLogs = prayersRes.logs || [];
    state.prayerStats = prayersRes.stats || { streak: 0, total_takbir: 0 };
    state.checklistItems = itemsRes.items || [];
    state.checklistLogs = clRes.logs || [];
    state.extras = exRes.extras || [];
    state.duas = duasRes.duas || [];
    state.resources = resRes.resources || [];
    state.notices = noticesRes.notices || [];
    state.feedback = fbRes.feedback || [];
    state.qa = qaRes.questions || [];
    state.leaderboard = lbRes.leaderboard || [];
    state.attendance = attRes.attendance || null;
    state.attendanceSessionActive = !!attRes.active_session_exists;
    state.attendanceSessionExpiresAt = attRes.session_expires_at || "";
    if (attRes.policy) state.attendancePolicy = attRes.policy;

    const offset = computeDayOffset(state.user.start_date);
    const clampedOffset120 = Math.min(120, Math.max(1, offset));
    state.selectedDay40 = Math.min(40, Math.max(1, offset));
    state.selectedMonth = Math.floor((clampedOffset120 - 1) / 30) + 1;
    state.selectedDay30 = ((clampedOffset120 - 1) % 30) + 1;

    saveOfflineCache();

    $("auth-view").classList.add("hidden");
    $("app-view").classList.remove("hidden");
    $("mobile-nav").classList.remove("hidden");
    $("logout-btn").classList.remove("hidden");
    if ($("profile-open-btn")) {
      $("profile-open-btn").classList.remove("hidden");
      $("profile-open-btn").style.display = "inline-flex";
    }
    renderAll();
  }

  async function loadBatches() {
    try {
      const res = await api("/api/batches");
      state.batches = res.batches || [];
      try { localStorage.setItem("ft_batches_cache", JSON.stringify(state.batches)); } catch (e) {}
    } catch (e) {
      try {
        const cachedB = JSON.parse(localStorage.getItem("ft_batches_cache") || "[]");
        if (Array.isArray(cachedB) && cachedB.length) state.batches = cachedB;
      } catch (ce) {}
    }
    if ($("reg-batch") && state.batches.length) {
      $("reg-batch").innerHTML = state.batches
        .map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`)
        .join("");
    }
  }

  function switchTab(tabName) {
    const resolvedTab = tabName === "community" ? "library" : tabName;
    if ($("student-banner")) {
      $("student-banner").classList.toggle("hidden", resolvedTab !== "takbir");
    }
    ["takbir", "checklist", "quran", "divisions", "library"].forEach((name) => {
      const panel = $(`panel-${name}`);
      if (panel) panel.classList.toggle("hidden", name !== resolvedTab);
      document.querySelectorAll(`[data-tab="${name}"]`).forEach((b) => {
        const active = name === resolvedTab;
        b.classList.toggle("active", active);
        if (b.getAttribute("role") === "tab") {
          b.setAttribute("aria-selected", active ? "true" : "false");
        }
      });
    });
    if (resolvedTab === "divisions") {
      renderDivisionsTab(true);
    }
    if (resolvedTab === "library") {
      if (tabName === "community" && $("more-view-forum-btn")) {
        $("more-view-forum-btn").click();
      }
      refreshLibraryData(false);
    }
  }

  let divisionsSubtab = "general";
  let alimPartFilter = "all";
  let alimReaderChapter = null;
  let alimReaderSlideIdx = 0;
  let genReaderFolder = null;
  let genReaderSlideIdx = 0;
  let syllabusCustomItems = [];

  async function renderDivisionsTab(fetchRemote = false) {
    if (fetchRemote) {
      try {
        const res = await api("/api/syllabus");
        syllabusCustomItems = res.items || [];
        try { localStorage.setItem("ft_syllabus_cache", JSON.stringify(syllabusCustomItems)); } catch (e) {}
      } catch (e) {
        try {
          const cachedS = JSON.parse(localStorage.getItem("ft_syllabus_cache") || "null");
          if (Array.isArray(cachedS)) syllabusCustomItems = cachedS;
        } catch (ce) {}
      }
    }
    const isBn = state.lang === "bn";
    const unlockedGen = syllabusCustomItems.filter((it) => it.division === "general");
    const unlockedAlim = syllabusCustomItems.filter((it) => it.division === "alim");
    const unlockedPaths = new Set(unlockedGen.map((it) => it.pdf_path).filter(Boolean));
    const genFolders = (Array.isArray(window.GENERAL_SYLLABUS_DATA) ? window.GENERAL_SYLLABUS_DATA : [])
      .map((fld) => ({ ...fld, pdfs: (fld.pdfs || []).filter((p) => unlockedPaths.has(p.rel_path)) }))
      .filter((fld) => fld.pdfs.length > 0);
    const alimPartsCount = new Set(unlockedAlim.map((it) => it.folder_name)).size;
    if ($("div-subtab-general")) {
      $("div-subtab-general").textContent = isBn
        ? `জেনারেল বিভাগ (${genFolders.length} ফোল্ডার • ${unlockedGen.length} PDF)`
        : `General (${genFolders.length} Folders • ${unlockedGen.length} PDFs)`;
    }
    if ($("div-subtab-alim")) {
      $("div-subtab-alim").textContent = isBn
        ? `আলেম বিভাগ (${alimPartsCount} পর্ব • ${unlockedAlim.length} অধ্যায় স্লাইড)`
        : `Alim (${alimPartsCount} Parts • ${unlockedAlim.length} Chapters)`;
    }
    if ($("lbl-divisions-title")) $("lbl-divisions-title").textContent = isBn ? "জেনারেল বিভাগ ও আলেম বিভাগ" : "General & Alim Divisions";
    const myBatchTxt = state.user?.batch_name ? ` (${state.user.batch_name})` : "";
    if ($("lbl-divisions-sub")) $("lbl-divisions-sub").textContent = isBn ? `আপনার ব্যাচের${myBatchTxt} জন্য অ্যাডমিন আনলককৃত ফোল্ডার, পাঠ্যনোট স্লাইড ও পিডিএফ` : `Admin-unlocked folders, slides & PDFs for your batch${myBatchTxt}`;
    if ($("div-subtab-general")) $("div-subtab-general").classList.toggle("btn-primary", divisionsSubtab === "general");
    if ($("div-subtab-alim")) $("div-subtab-alim").classList.toggle("btn-primary", divisionsSubtab === "alim");
    if ($("div-general-panel")) $("div-general-panel").classList.toggle("hidden", divisionsSubtab !== "general");
    if ($("div-alim-panel")) $("div-alim-panel").classList.toggle("hidden", divisionsSubtab !== "alim");
    renderGeneralSyllabus();
    renderAlimSyllabus();
  }

  function renderGeneralSyllabus() {
    const listEl = $("div-general-list");
    const customEl = $("div-general-custom-list");
    if (!listEl) return;
    const isBn = state.lang === "bn";
    const q = ($("div-general-search")?.value || "").trim().toLowerCase();

    const unlockedGen = syllabusCustomItems.filter((it) => it.division === "general");
    const unlockedByPath = new Map();
    unlockedGen.forEach((it) => {
      if (it.pdf_path) unlockedByPath.set(it.pdf_path, it);
    });

    if (customEl) {
      const builtInPaths = new Set((Array.isArray(window.GENERAL_SYLLABUS_DATA) ? window.GENERAL_SYLLABUS_DATA : []).flatMap((f) => (f.pdfs || []).map((p) => p.rel_path)));
      const customGen = unlockedGen.filter((it) => (!it.pdf_path || !builtInPaths.has(it.pdf_path)) && (!q || `${it.folder_name} ${it.title_bn} ${it.summary_bn}`.toLowerCase().includes(q)));
      customEl.innerHTML = customGen.map((it) => `
        <article class="card card-sm stack-sm" style="border-left:4px solid var(--accent-primary);">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong>${escapeHtml(it.folder_name)} — ${isBn ? "পার্ট" : "Part"} ${it.part_no}: ${escapeHtml(it.title_bn)}</strong>
            <span class="pill">${escapeHtml(it.page_range || "D1")}</span>
          </div>
          ${it.summary_bn ? `<p style="margin:0; font-size:0.9rem; color:var(--text-secondary);">${escapeHtml(it.summary_bn)}</p>` : ""}
        </article>
      `).join("");
    }

    const folders = Array.isArray(window.GENERAL_SYLLABUS_DATA) ? window.GENERAL_SYLLABUS_DATA : [];
    const unlockedFolders = folders
      .map((fld) => {
        const unlockedPdfs = (fld.pdfs || []).filter((p) => unlockedByPath.has(p.rel_path));
        return { ...fld, pdfs: unlockedPdfs };
      })
      .filter((fld) => fld.pdfs.length > 0);

    if (unlockedFolders.length === 0 && (!customEl || !customEl.innerHTML.trim())) {
      listEl.innerHTML = `<div class="card card-sm"><p style="margin:0; font-weight:500; display:flex; align-items:center; gap:8px;">${UI_ICONS.lock} <span>${isBn ? "বর্তমানে জেনারেল বিভাগের কোনো ফোল্ডার বা পিডিএফ আনলক করা নেই। অ্যাডমিন প্যানেল থেকে আনলক করলে এখানে দেখতে ও পড়তে পারবেন।" : "No General folders or PDFs are unlocked yet. An admin must unlock them first."}</span></p></div>`;
      return;
    }

    const filtered = unlockedFolders.map((fld) => {
      const folderMatch = !q || fld.folder.toLowerCase().includes(q);
      const pdfs = folderMatch ? fld.pdfs : fld.pdfs.filter((p) => `${p.name} ${p.filename}`.toLowerCase().includes(q));
      return { ...fld, pdfs };
    }).filter((fld) => fld.pdfs.length > 0);

    if (filtered.length === 0) {
      listEl.innerHTML = unlockedFolders.length === 0 ? "" : `<p class="brand-subtitle">${isBn ? "খোঁজার সাথে মিল রয়েছে এমন কোনো আনলককৃত ফোল্ডার পাওয়া যায়নি।" : "No unlocked folders match your search."}</p>`;
      return;
    }

    const tokQ = state.token ? `&token=${encodeURIComponent(state.token)}` : "";
    listEl.innerHTML = filtered.map((fld) => `
      <details class="card card-sm stack-sm" ${q ? "open" : ""}>
        <summary style="cursor:pointer; font-weight:600; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <span style="display:inline-flex; align-items:center; gap:8px;">${UI_ICONS.folder} ${escapeHtml(fld.folder)}</span>
          <span style="display:flex; gap:6px; align-items:center;">
            ${fld.slides && fld.slides.length ? `<span class="pill gold">${fld.slides.length} ${isBn ? "স্লাইড" : "Slides"}</span>` : ""}
            <span class="pill">${fld.pdfs.length} ${isBn ? "টি পিডিএফ" : "PDFs"}</span>
          </span>
        </summary>
        <div class="stack-sm" style="margin-top:10px;">
          ${fld.slides && fld.slides.length ? `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 10px; background:var(--bg-subtle); border-radius:8px;">
              <strong style="display:inline-flex; align-items:center; gap:6px;">${UI_ICONS.slides} ${isBn ? "এই ফোল্ডারের প্রেজেন্টেশন স্লাইড ও পাঠ্যনোট" : "Folder Presentation Slides & Notes"} (${fld.slides.length})</strong>
              <button type="button" class="btn btn-gold btn-sm" data-open-gen-slides="${fld.serial}">${isBn ? "স্লাইড পড়ুন" : "Open Slides"}</button>
            </div>
          ` : ""}
          ${fld.pdfs.map((pdf) => `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 10px; border:1px solid var(--border-hairline); border-radius:8px;">
              <div style="flex:1; min-width:200px;">
                <span class="pill" style="margin-right:6px;">Part ${pdf.part}</span>
                <strong>${escapeHtml(pdf.name)}</strong>
                <span class="brand-subtitle" style="margin-left:6px;">(${pdf.size_mb} MB)</span>
              </div>
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button type="button" class="btn btn-primary btn-sm" data-open-gen-pdf="${escapeHtml(pdf.rel_path)}" data-gen-pdf-title="${escapeHtml(`${fld.folder} — Part ${pdf.part}: ${pdf.name}`)}">${isBn ? "স্লাইড / পিডিএফ পড়ুন" : "Read Here"}</button>
                <a class="btn btn-sm" href="/api/syllabus-pdf?path=${encodeURIComponent(pdf.rel_path)}${tokQ}" target="_blank" rel="noopener">${isBn ? "নতুন ট্যাবে খুলুন" : "New Tab"}</a>
              </div>
            </div>
          `).join("")}
        </div>
      </details>
    `).join("");

    listEl.querySelectorAll("[data-open-gen-slides]").forEach((btn) => {
      btn.addEventListener("click", () => openGeneralSlideDeck(Number(btn.dataset.openGenSlides), 0));
    });
    listEl.querySelectorAll("[data-open-gen-pdf]").forEach((btn) => {
      btn.addEventListener("click", () => openGeneralPdfViewer(btn.dataset.openGenPdf, btn.dataset.genPdfTitle));
    });
  }

  function openGeneralSlideDeck(serial, slideIdx = 0) {
    const folders = Array.isArray(window.GENERAL_SYLLABUS_DATA) ? window.GENERAL_SYLLABUS_DATA : [];
    const fld = folders.find((f) => Number(f.serial) === Number(serial));
    if (!fld || !Array.isArray(fld.slides) || fld.slides.length === 0) return;
    genReaderFolder = fld;
    genReaderSlideIdx = Math.max(0, Math.min(slideIdx, fld.slides.length - 1));
    const slide = fld.slides[genReaderSlideIdx];
    const isBn = state.lang === "bn";
    const box = $("div-general-slide-reader");
    if (!box) return;
    box.classList.remove("hidden");
    $("gen-reader-folder-badge").textContent = fld.folder;
    $("gen-reader-slide-title").textContent = slide.slideTitle;
    $("gen-reader-slide-sub").textContent = slide.subtitle || "";
    $("gen-reader-slide-counter").textContent = `${isBn ? "স্লাইড" : "Slide"} ${genReaderSlideIdx + 1} / ${fld.slides.length}`;
    if ($("gen-reader-slide-pills")) {
      $("gen-reader-slide-pills").innerHTML = fld.slides.map((s, idx) => `
        <button type="button" class="btn btn-sm ${idx === genReaderSlideIdx ? "btn-primary" : ""}" data-jump-gen-slide="${idx}">${isBn ? "স্লাইড" : "Slide"} ${idx + 1}</button>
      `).join("");
      $("gen-reader-slide-pills").querySelectorAll("[data-jump-gen-slide]").forEach((b) => {
        b.addEventListener("click", () => openGeneralSlideDeck(fld.serial, Number(b.dataset.jumpGenSlide)));
      });
    }
    $("gen-reader-left").innerHTML = (slide.left || []).map((t) => `<li>${escapeHtml(t)}</li>`).join("");
    $("gen-reader-right").innerHTML = (slide.right || []).map((t) => `<li>${escapeHtml(t)}</li>`).join("");
    $("gen-reader-prev").disabled = genReaderSlideIdx <= 0;
    $("gen-reader-next").disabled = genReaderSlideIdx >= fld.slides.length - 1;
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function openGeneralPdfViewer(relPath, titleText) {
    const box = $("div-general-pdf-viewer");
    const frame = $("gen-pdf-frame");
    const titleEl = $("gen-pdf-viewer-title");
    const tabLink = $("gen-pdf-newtab");
    if (!box || !frame) return;
    const tokQ = state.token ? `&token=${encodeURIComponent(state.token)}` : "";
    const pdfUrl = `/api/syllabus-pdf?path=${encodeURIComponent(relPath)}${tokQ}`;
    if (titleEl) titleEl.textContent = titleText || relPath;
    if (tabLink) tabLink.href = pdfUrl;
    frame.src = pdfUrl;
    box.classList.remove("hidden");
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderAlimSyllabus() {
    const listEl = $("div-alim-list");
    const customEl = $("div-alim-custom-list");
    if (!listEl) return;
    const isBn = state.lang === "bn";
    const q = ($("div-alim-search")?.value || "").trim().toLowerCase();

    const unlockedAlim = syllabusCustomItems.filter((it) => it.division === "alim");
    const unlockedAlimKeys = new Set(unlockedAlim.map((it) => `${it.folder_name}::${it.title_bn}`));

    if (customEl) {
      const builtInAlimKeys = new Set((Array.isArray(window.ALIM_SYLLABUS_DATA) ? window.ALIM_SYLLABUS_DATA : []).flatMap((pt) => (pt.chapters || []).map((ch) => `${pt.partTitleBn}::${ch.titleBn}`)));
      const customAlim = unlockedAlim.filter((it) => !builtInAlimKeys.has(`${it.folder_name}::${it.title_bn}`) && (!q || `${it.folder_name} ${it.title_bn} ${it.summary_bn}`.toLowerCase().includes(q)));
      customEl.innerHTML = customAlim.map((it) => `
        <article class="card card-sm stack-sm" style="border-left:4px solid var(--accent-gold);">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong>${escapeHtml(it.folder_name)} — ${isBn ? "পার্ট" : "Part"} ${it.part_no}: ${escapeHtml(it.title_bn)}</strong>
            <span class="pill">${escapeHtml(it.page_range || "D1")}</span>
          </div>
          ${it.summary_bn ? `<p style="margin:0; font-size:0.9rem; color:var(--text-secondary);">${escapeHtml(it.summary_bn)}</p>` : ""}
        </article>
      `).join("");
    }

    const parts = Array.isArray(window.ALIM_SYLLABUS_DATA) ? window.ALIM_SYLLABUS_DATA : [];
    const unlockedParts = parts
      .map((pt) => ({
        ...pt,
        chapters: (pt.chapters || []).filter((ch) => unlockedAlimKeys.has(`${pt.partTitleBn}::${ch.titleBn}`)),
      }))
      .filter((pt) => pt.chapters.length > 0);

    if (unlockedParts.length === 0 && (!customEl || !customEl.innerHTML.trim())) {
      listEl.innerHTML = `<div class="card card-sm"><p style="margin:0; font-weight:500; display:flex; align-items:center; gap:8px;">${UI_ICONS.lock} <span>${isBn ? "বর্তমানে আলেম বিভাগের কোনো অধ্যায় বা স্লাইড আনলক করা নেই। অ্যাডমিন প্যানেল থেকে আনলক করলে এখানে দেখতে ও পড়তে পারবেন।" : "No Alim chapters or slides are unlocked yet. An admin must unlock them first."}</span></p></div>`;
      return;
    }

    const visibleParts = unlockedParts
      .filter((pt) => alimPartFilter === "all" || String(pt.partNo) === String(alimPartFilter))
      .map((pt) => {
        const chapters = pt.chapters.filter((ch) => {
          if (!q) return true;
          const hay = `${pt.partTitleBn} ${ch.titleBn} ${ch.titleEn} ${ch.slides.map((s) => `${s.slideTitle} ${s.points.join(" ")}`).join(" ")}`.toLowerCase();
          return hay.includes(q);
        });
        return { ...pt, chapters };
      })
      .filter((pt) => pt.chapters.length > 0);

    if (visibleParts.length === 0) {
      listEl.innerHTML = unlockedParts.length === 0 ? "" : `<p class="brand-subtitle">${isBn ? "কোনো পর্ব বা অধ্যায় পাওয়া যায়নি।" : "No Alim parts or chapters found."}</p>`;
      return;
    }

    listEl.innerHTML = visibleParts.map((pt) => `
      <details class="card card-sm stack-sm" open>
        <summary style="cursor:pointer; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; font-weight:600;">
          <span style="font-size:1.05rem;">${escapeHtml(isBn ? pt.partTitleBn : pt.partTitleEn)}</span>
          <span class="pill">${isBn ? "পৃষ্ঠা" : "Pages"} ${escapeHtml(pt.pageRange)} • ${pt.chapters.length} ${isBn ? "টি অধ্যায়" : "Chapters"}</span>
        </summary>
        <div class="grid-2" style="margin-top:10px;">
          ${pt.chapters.map((ch) => `
            <article class="card card-sm stack-sm alim-ch-card" data-open-alim-ch="${escapeHtml(ch.id)}" style="border:1px solid var(--border-hairline); cursor:pointer;">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                <strong>${ch.serial}. ${escapeHtml(isBn ? ch.titleBn : ch.titleEn)}</strong>
                <span class="pill">${isBn ? "পৃষ্ঠা" : "p."} ${escapeHtml(ch.pageRange)}</span>
              </div>
              <p class="brand-subtitle" style="margin:0;">${ch.slides.length} ${isBn ? "টি স্লাইড" : "Slides"} — ${escapeHtml(ch.slides[0]?.slideTitle || "")}</p>
              <button type="button" class="btn btn-primary btn-sm" data-open-alim-ch="${escapeHtml(ch.id)}">${isBn ? "স্লাইড পড়ুন" : "Open Slides"}</button>
            </article>
          `).join("")}
        </div>
      </details>
    `).join("");

    listEl.querySelectorAll(".alim-ch-card").forEach((card) => {
      card.addEventListener("click", (e) => {
        const chId = card.dataset.openAlimCh;
        if (chId) {
          e.stopPropagation();
          openAlimSlideDeck(chId, 0);
        }
      });
    });
  }

  function openAlimSlideDeck(chapterId, slideIdx = 0) {
    const parts = Array.isArray(window.ALIM_SYLLABUS_DATA) ? window.ALIM_SYLLABUS_DATA : [];
    let foundPart = null;
    let foundChapter = null;
    for (const pt of parts) {
      const ch = pt.chapters.find((c) => c.id === chapterId);
      if (ch) {
        foundPart = pt;
        foundChapter = ch;
        break;
      }
    }
    if (!foundChapter) return;
    alimReaderChapter = foundChapter;
    alimReaderSlideIdx = Math.max(0, Math.min(slideIdx, foundChapter.slides.length - 1));
    const slide = foundChapter.slides[alimReaderSlideIdx];
    const isBn = state.lang === "bn";
    $("div-alim-slide-reader").classList.remove("hidden");
    $("alim-reader-part-badge").textContent = isBn ? foundPart.partTitleBn : foundPart.partTitleEn;
    $("alim-reader-chapter-title").textContent = `${foundChapter.serial}. ${isBn ? foundChapter.titleBn : foundChapter.titleEn} (${isBn ? "পৃষ্ঠা" : "p."} ${foundChapter.pageRange})`;
    $("alim-reader-slide-title").textContent = slide.slideTitle;
    $("alim-reader-slide-counter").textContent = `${isBn ? "স্লাইড" : "Slide"} ${alimReaderSlideIdx + 1} / ${foundChapter.slides.length}`;
    if ($("alim-reader-slide-pills")) {
      $("alim-reader-slide-pills").innerHTML = foundChapter.slides.map((s, idx) => `
        <button type="button" class="btn btn-sm ${idx === alimReaderSlideIdx ? "btn-primary" : ""}" data-jump-slide="${idx}">${isBn ? "স্লাইড" : "Slide"} ${idx + 1}</button>
      `).join("");
      $("alim-reader-slide-pills").querySelectorAll("[data-jump-slide]").forEach((b) => {
        b.addEventListener("click", () => openAlimSlideDeck(foundChapter.id, Number(b.dataset.jumpSlide)));
      });
    }
    $("alim-reader-points").innerHTML = slide.points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join("");
    $("alim-reader-ref").textContent = slide.ref ? `${isBn ? "সূত্র:" : "Ref:"} ${slide.ref}` : "";
    $("alim-reader-prev").disabled = alimReaderSlideIdx <= 0;
    $("alim-reader-next").disabled = alimReaderSlideIdx >= foundChapter.slides.length - 1;
    $("div-alim-slide-reader").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function bindEvents() {
    document.querySelectorAll("[data-toggle-pw]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const inp = $(btn.dataset.togglePw);
        if (!inp) return;
        const show = inp.type === "password";
        inp.type = show ? "text" : "password";
        btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
        btn.innerHTML = show
          ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`
          : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
      });
    });

    if ($("day40-scroll-prev") && $("day40-strip")) {
      $("day40-scroll-prev").addEventListener("click", () => { $("day40-strip").scrollBy({ left: -240, behavior: "smooth" }); });
    }
    if ($("day40-scroll-next") && $("day40-strip")) {
      $("day40-scroll-next").addEventListener("click", () => { $("day40-strip").scrollBy({ left: 240, behavior: "smooth" }); });
    }
    if ($("day30-scroll-prev") && $("day30-strip")) {
      $("day30-scroll-prev").addEventListener("click", () => { $("day30-strip").scrollBy({ left: -240, behavior: "smooth" }); });
    }
    if ($("day30-scroll-next") && $("day30-strip")) {
      $("day30-scroll-next").addEventListener("click", () => { $("day30-strip").scrollBy({ left: 240, behavior: "smooth" }); });
    }

    $("lang-toggle").addEventListener("click", () => {
      state.lang = state.lang === "bn" ? "en" : "bn";
      applyLanguage();
      closeMobileMenu();
    });
    $("theme-toggle").addEventListener("click", () => {
      state.theme = state.theme === "dark" ? "light" : "dark";
      applyTheme(true);
      closeMobileMenu();
    });
    if ($("mobile-theme-btn")) {
      $("mobile-theme-btn").addEventListener("click", () => {
        state.theme = state.theme === "dark" ? "light" : "dark";
        applyTheme(true);
      });
    }
    if ($("mobile-menu-btn") && $("topbar-actions")) {
      $("mobile-menu-btn").addEventListener("click", (e) => {
        e.stopPropagation();
        const open = $("topbar-actions").classList.toggle("menu-open");
        $("mobile-menu-btn").setAttribute("aria-expanded", String(open));
      });
      document.addEventListener("click", (e) => {
        if (
          $("topbar-actions").classList.contains("menu-open") &&
          !$("topbar-actions").contains(e.target) &&
          !$("mobile-menu-btn").contains(e.target)
        ) {
          closeMobileMenu();
        }
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closeMobileMenu();
      });
    }
    const showAuthPanel = (panel) => {
      $("login-form").classList.toggle("hidden", panel !== "login");
      $("register-form").classList.toggle("hidden", panel !== "register");
      if ($("forgot-form")) $("forgot-form").classList.toggle("hidden", panel !== "forgot");
      const isReg = panel === "register";
      $("show-login-btn").classList.toggle("active", !isReg);
      $("show-login-btn").setAttribute("aria-selected", String(!isReg));
      $("show-register-btn").classList.toggle("active", isReg);
      $("show-register-btn").setAttribute("aria-selected", String(isReg));
    };
    $("show-login-btn").addEventListener("click", () => showAuthPanel("login"));
    $("show-register-btn").addEventListener("click", () => showAuthPanel("register"));
    if ($("show-forgot-btn")) {
      $("show-forgot-btn").addEventListener("click", () => {
        $("login-error").classList.add("hidden");
        if ($("login-success")) $("login-success").classList.add("hidden");
        if ($("forgot-error")) $("forgot-error").classList.add("hidden");
        if ($("forgot-contact") && $("login-contact").value.trim()) {
          $("forgot-contact").value = $("login-contact").value.trim();
        }
        showAuthPanel("forgot");
      });
    }
    if ($("back-to-login-btn")) {
      $("back-to-login-btn").addEventListener("click", () => showAuthPanel("login"));
    }

    const saveGoalsFromInputs = () => {
      state.personalGoals = {
        dailyTakbir: Math.min(5, Math.max(1, Number($("goal-daily-takbir")?.value || 5))),
        quranPages: Math.max(0, Number($("goal-quran-pages")?.value || 0)),
        targetPct: Math.min(100, Math.max(10, Number($("goal-target-pct")?.value || 80))),
      };
      localStorage.setItem("ft_personal_goals", JSON.stringify(state.personalGoals));
      renderPersonalGoals();
    };
    ["goal-daily-takbir", "goal-quran-pages", "goal-target-pct"].forEach((gid) => {
      if ($(gid)) $(gid).addEventListener("input", saveGoalsFromInputs);
    });

    $("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("login-error").classList.add("hidden");
      try {
        const res = await api("/api/auth/login", {
          method: "POST",
          body: {
            contact: $("login-contact").value.trim(),
            password: $("login-password").value.trim(),
          },
        });
        state.token = res.token;
        localStorage.setItem("ft_token", state.token);
        await loadAllData();
      } catch (err) {
        $("login-error").textContent = err.message;
        $("login-error").classList.remove("hidden");
      }
    });

    $("send-otp-btn").addEventListener("click", async () => {
      $("reg-error").classList.add("hidden");
      $("otp-showcase").classList.add("hidden");
      const contact = $("reg-contact").value.trim();
      if (!contact) {
        $("reg-error").textContent = t("contactLabel");
        $("reg-error").classList.remove("hidden");
        return;
      }
      try {
        const res = await api("/api/auth/send-otp", { method: "POST", body: { contact } });
        $("otp-status-msg").textContent = state.lang === "bn" ? res.message_bn : res.message_en;
        $("otp-showcase").classList.remove("hidden");
        if (res.demo_otp) {
          $("otp-demo-row").classList.remove("hidden");
          $("otp-demo-code").textContent = res.demo_otp;
        } else {
          $("otp-demo-row").classList.add("hidden");
        }
      } catch (err) {
        $("reg-error").textContent = err.message;
        $("reg-error").classList.remove("hidden");
      }
    });

    $("fill-otp-btn").addEventListener("click", () => {
      const code = $("otp-demo-code").textContent.trim();
      if (code) $("reg-otp").value = code;
    });

    $("register-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("reg-error").classList.add("hidden");
      try {
        const res = await api("/api/auth/register", {
          method: "POST",
          body: {
            name: $("reg-name").value.trim(),
            roll: $("reg-roll").value.trim(),
            batch_id: Number($("reg-batch").value),
            contact: $("reg-contact").value.trim(),
            otp_code: $("reg-otp").value.trim(),
            password: $("reg-password").value.trim(),
          },
        });
        if (res.pending || !res.token) {
          $("register-form").reset();
          $("otp-showcase").classList.add("hidden");
          if ($("login-success")) {
            $("login-success").textContent = (state.lang === "bn" ? res.message_bn : res.message_en) || t("pendingApprovalMsg");
            $("login-success").classList.remove("hidden");
          }
          showAuthPanel("login");
          return;
        }
        state.token = res.token;
        localStorage.setItem("ft_token", state.token);
        await loadAllData();
      } catch (err) {
        $("reg-error").textContent = err.message;
        $("reg-error").classList.remove("hidden");
      }
    });

    if ($("send-forgot-otp-btn")) {
      $("send-forgot-otp-btn").addEventListener("click", async () => {
        $("forgot-error").classList.add("hidden");
        $("forgot-otp-showcase").classList.add("hidden");
        const contact = $("forgot-contact").value.trim();
        if (!contact) {
          $("forgot-error").textContent = t("forgotContactLabel");
          $("forgot-error").classList.remove("hidden");
          return;
        }
        try {
          const res = await api("/api/auth/forgot-password/send-otp", { method: "POST", body: { contact } });
          $("forgot-otp-status-msg").textContent = state.lang === "bn" ? res.message_bn : res.message_en;
          $("forgot-otp-showcase").classList.remove("hidden");
          if (res.demo_otp) {
            $("forgot-otp-demo-row").classList.remove("hidden");
            $("forgot-otp-demo-code").textContent = res.demo_otp;
          } else {
            $("forgot-otp-demo-row").classList.add("hidden");
          }
        } catch (err) {
          $("forgot-error").textContent = err.message;
          $("forgot-error").classList.remove("hidden");
        }
      });
    }

    if ($("fill-forgot-otp-btn")) {
      $("fill-forgot-otp-btn").addEventListener("click", () => {
        const code = $("forgot-otp-demo-code").textContent.trim();
        if (code) $("forgot-otp").value = code;
      });
    }

    if ($("forgot-form")) {
      $("forgot-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        $("forgot-error").classList.add("hidden");
        try {
          const contact = $("forgot-contact").value.trim();
          const res = await api("/api/auth/forgot-password/reset", {
            method: "POST",
            body: {
              contact,
              otp_code: $("forgot-otp").value.trim(),
              new_password: $("forgot-new-password").value.trim(),
            },
          });
          $("forgot-form").reset();
          $("forgot-otp-showcase").classList.add("hidden");
          $("login-contact").value = contact;
          $("login-password").value = "";
          if ($("login-success")) {
            $("login-success").textContent = (state.lang === "bn" ? res.message_bn : res.message_en) || t("forgotSuccessFallback");
            $("login-success").classList.remove("hidden");
          }
          showAuthPanel("login");
        } catch (err) {
          $("forgot-error").textContent = err.message;
          $("forgot-error").classList.remove("hidden");
        }
      });
    }

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      updatePwaInstallVisibility();
    });

    window.addEventListener("appinstalled", () => {
      state.deferredInstallPrompt = null;
      updatePwaInstallVisibility();
      showToast(state.lang === "bn" ? "অ্যাপটি সফলভাবে ইনস্টল হয়েছে!" : "App installed successfully!");
    });

    $("install-app-btn").addEventListener("click", async () => {
      closeMobileMenu();
      if (state.deferredInstallPrompt) {
        state.deferredInstallPrompt.prompt();
        await state.deferredInstallPrompt.userChoice;
        state.deferredInstallPrompt = null;
      } else {
        $("install-modal").classList.remove("hidden");
      }
    });

    $("close-install-modal").addEventListener("click", () => {
      $("install-modal").classList.add("hidden");
    });
    $("install-modal").addEventListener("click", (e) => {
      if (e.target === $("install-modal")) {
        $("install-modal").classList.add("hidden");
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !$("install-modal").classList.contains("hidden")) {
        $("install-modal").classList.add("hidden");
      }
    });

    $("logout-btn").addEventListener("click", async () => {
      closeMobileMenu();
      stopQuranAudio();
      try {
        await api("/api/auth/logout", { method: "POST" });
      } catch (e) {}
      state.token = "";
      state.user = null;
      state.pendingAvatarUrl = undefined;
      nisabManuallyEdited = false;
      localStorage.removeItem("ft_token");
      localStorage.removeItem("ft_offline_cache");
      document.documentElement.classList.remove("ft-has-token");
      $("auth-view").classList.remove("hidden");
      $("app-view").classList.add("hidden");
      $("mobile-nav").classList.add("hidden");
      $("logout-btn").classList.add("hidden");
      if ($("profile-open-btn")) {
        $("profile-open-btn").classList.add("hidden");
        $("profile-open-btn").style.display = "none";
      }
      if ($("profile-modal")) $("profile-modal").classList.add("hidden");
    });

    if ($("profile-open-btn") && $("profile-modal")) {
      $("profile-open-btn").addEventListener("click", () => {
        closeMobileMenu();
        state.pendingAvatarUrl = state.user?.avatar_url || "";
        renderProfileUI();
        $("profile-modal").classList.remove("hidden");
      });
      $("close-profile-modal").addEventListener("click", () => {
        state.pendingAvatarUrl = undefined;
        $("profile-modal").classList.add("hidden");
      });
      $("profile-modal").addEventListener("click", (e) => {
        if (e.target === $("profile-modal")) {
          state.pendingAvatarUrl = undefined;
          $("profile-modal").classList.add("hidden");
        }
      });
      $("prof-photo-input").addEventListener("change", async () => {
        const file = $("prof-photo-input").files && $("prof-photo-input").files[0];
        if (!file) return;
        try {
          state.pendingAvatarUrl = await resizeImageFileToDataUrl(file, 160);
          renderAvatarInto($("prof-preview-circle"), state.pendingAvatarUrl, state.user?.name);
        } catch (err) {
          showToast(err.message);
        }
      });
      $("prof-remove-photo-btn").addEventListener("click", () => {
        state.pendingAvatarUrl = "";
        $("prof-photo-input").value = "";
        renderAvatarInto($("prof-preview-circle"), "", state.user?.name);
      });
      $("profile-save-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          const body = {
            name: $("prof-name").value.trim(),
            roll: $("prof-roll").value.trim(),
          };
          if (state.pendingAvatarUrl !== undefined) {
            body.avatar_url = state.pendingAvatarUrl;
          }
          const res = await api("/api/profile", { method: "POST", body });
          if (res.user) {
            state.user = res.user;
            state.pendingAvatarUrl = undefined;
            saveOfflineCache();
            renderProfileUI();
            renderBanner();
          }
          showToast(t("profSavedMsg"));
        } catch (err) {
          showToast(err.message);
        }
      });
      $("profile-password-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await api("/api/profile/password", {
            method: "POST",
            body: {
              current_password: $("prof-cur-pw").value,
              new_password: $("prof-new-pw").value,
            },
          });
          $("profile-password-form").reset();
          showToast(t("pwUpdatedMsg"));
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    if ($("refresh-library-btn")) {
      $("refresh-library-btn").addEventListener("click", () => refreshLibraryData(true));
    }

    document.querySelectorAll(".quran-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => setQuranMode(btn.dataset.qmode, true));
    });

    if ($("quran-qari-select")) {
      $("quran-qari-select").addEventListener("change", () => stopQuranAudio());
    }
    if ($("quran-stop-audio-btn")) {
      $("quran-stop-audio-btn").addEventListener("click", stopQuranAudio);
    }
    if ($("duas-stop-audio-btn")) {
      $("duas-stop-audio-btn").addEventListener("click", stopQuranAudio);
    }
    if ($("z-nisab-standard")) {
      $("z-nisab-standard").addEventListener("change", () => {
        nisabManuallyEdited = false;
        loadLiveZakatNisab(false);
      });
    }
    if ($("z-refresh-nisab-btn")) {
      $("z-refresh-nisab-btn").addEventListener("click", () => {
        nisabManuallyEdited = false;
        loadLiveZakatNisab(true);
      });
    }

    if ($("quran-play-surah-btn")) {
      $("quran-play-surah-btn").addEventListener("click", async () => {
        const sNum = Number($("quran-surah-select")?.value || 1);
        stopQuranAudio();
        const mySession = audioSessionSeq;
        if (state.quranMode === "qaida") {
          setQuranMode("surah");
        }
        await loadSurahReader(sNum);
        if (audioSessionSeq !== mySession) return;
        const queue = getActiveSurahAudioQueue(sNum);
        if (!queue.length) return;
        quranPlayAllAbort = false;
        if ($("quran-stop-audio-btn")) $("quran-stop-audio-btn").classList.remove("hidden");
        for (const item of queue) {
          if (quranPlayAllAbort || audioSessionSeq !== mySession) break;
          const ok = await playAyahMp3OrTts(item.globalNum, item.ar, item.ref, mySession, true);
          if (!ok) break;
        }
        if (audioSessionSeq === mySession && $("quran-stop-audio-btn")) {
          $("quran-stop-audio-btn").classList.add("hidden");
        }
      });
    }

    if ($("btn-att-toggle-code")) {
      $("btn-att-toggle-code").addEventListener("click", () => {
        if ($("att-access-code")) {
          $("att-access-code").classList.toggle("hidden");
          if (!$("att-access-code").classList.contains("hidden")) {
            $("att-access-code").focus();
          }
        }
      });
    }

    if ($("btn-att-checkin")) {
      $("btn-att-checkin").addEventListener("click", async () => {
        const code = ($("att-access-code")?.value || "").trim();
        try {
          const coords = await getAttendanceLocationIfRequired();
          const res = await api("/api/attendance/check-in", {
            method: "POST",
            body: { access_code: code, device_id: getDeviceId(), ...coords },
          });
          state.attendance = res.attendance;
          renderClassAttendanceCard();
          showToast(t("savedMsg"));
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    if ($("btn-att-checkout")) {
      $("btn-att-checkout").addEventListener("click", async () => {
        const code = ($("att-access-code")?.value || "").trim();
        try {
          const coords = await getAttendanceLocationIfRequired();
          const res = await api("/api/attendance/check-out", {
            method: "POST",
            body: { access_code: code, device_id: getDeviceId(), ...coords },
          });
          state.attendance = res.attendance;
          renderClassAttendanceCard();
          showToast(t("savedMsg"));
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    if ($("mini-audio-stop-btn")) {
      $("mini-audio-stop-btn").addEventListener("click", stopQuranAudio);
    }

    const openQuickHelp = () => {
      closeMobileMenu();
      if ($("quick-help-modal")) $("quick-help-modal").classList.remove("hidden");
    };
    if ($("help-modal-btn")) $("help-modal-btn").addEventListener("click", openQuickHelp);
    if ($("mobile-help-btn")) $("mobile-help-btn").addEventListener("click", openQuickHelp);
    if ($("close-quick-help-modal")) {
      $("close-quick-help-modal").addEventListener("click", () => $("quick-help-modal").classList.add("hidden"));
    }
    if ($("quick-help-modal")) {
      $("quick-help-modal").addEventListener("click", (e) => {
        if (e.target === $("quick-help-modal")) $("quick-help-modal").classList.add("hidden");
      });
    }

    if ($("onboard-dismiss-btn")) {
      $("onboard-dismiss-btn").addEventListener("click", () => {
        localStorage.setItem("ft_onboard_dismissed", "1");
        if ($("welcome-onboarding-tip")) $("welcome-onboarding-tip").classList.add("hidden");
      });
    }
    if ($("onboard-salah-btn")) {
      $("onboard-salah-btn").addEventListener("click", () => {
        const el = $("waqt-sunnah-grid");
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
    if ($("onboard-deeds-btn")) {
      $("onboard-deeds-btn").addEventListener("click", () => switchTab("checklist"));
    }
    if ($("onboard-install-btn")) {
      $("onboard-install-btn").addEventListener("click", () => {
        if ($("install-app-btn")) $("install-app-btn").click();
      });
    }

    document.querySelectorAll("[data-more-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const view = btn.dataset.moreView || "all";
        document.querySelectorAll("[data-more-view]").forEach((b) => {
          const active = b.dataset.moreView === view;
          b.classList.toggle("active", active);
          b.classList.toggle("btn-primary", active);
        });
        if ($("lib-study-section")) $("lib-study-section").classList.toggle("hidden", view !== "all" && view !== "study");
        if ($("lib-kitab-section")) $("lib-kitab-section").classList.toggle("hidden", view !== "all" && view !== "kitab");
        if ($("lib-forum-section")) $("lib-forum-section").classList.toggle("hidden", view !== "all" && view !== "forum");
      });
    });

    document.querySelectorAll("[data-kcat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        kitabSelectedCat = btn.dataset.kcat || "all";
        document.querySelectorAll("[data-kcat]").forEach((b) => {
          const act = b.dataset.kcat === kitabSelectedCat;
          b.classList.toggle("active", act);
          b.classList.toggle("btn-primary", act);
        });
        renderKitabLibrary();
      });
    });
    if ($("kitab-search-input")) {
      $("kitab-search-input").addEventListener("input", renderKitabLibrary);
    }
    if ($("kitab-reader-close-btn")) {
      $("kitab-reader-close-btn").addEventListener("click", () => {
        if ($("kitab-reader-card")) $("kitab-reader-card").classList.add("hidden");
        if ($("kitab-reader-frame")) $("kitab-reader-frame").src = "about:blank";
      });
    }

    if ($("div-subtab-general")) {
      $("div-subtab-general").addEventListener("click", () => {
        divisionsSubtab = "general";
        renderDivisionsTab(false);
      });
    }
    if ($("div-subtab-alim")) {
      $("div-subtab-alim").addEventListener("click", () => {
        divisionsSubtab = "alim";
        renderDivisionsTab(false);
      });
    }
    if ($("div-general-search")) {
      $("div-general-search").addEventListener("input", () => renderGeneralSyllabus());
    }
    if ($("gen-reader-close")) {
      $("gen-reader-close").addEventListener("click", () => $("div-general-slide-reader").classList.add("hidden"));
    }
    if ($("gen-reader-prev")) {
      $("gen-reader-prev").addEventListener("click", () => {
        if (genReaderFolder && genReaderSlideIdx > 0) openGeneralSlideDeck(genReaderFolder.serial, genReaderSlideIdx - 1);
      });
    }
    if ($("gen-reader-next")) {
      $("gen-reader-next").addEventListener("click", () => {
        if (genReaderFolder && genReaderSlideIdx < genReaderFolder.slides.length - 1) openGeneralSlideDeck(genReaderFolder.serial, genReaderSlideIdx + 1);
      });
    }
    if ($("gen-pdf-viewer-close")) {
      $("gen-pdf-viewer-close").addEventListener("click", () => {
        $("div-general-pdf-viewer").classList.add("hidden");
        if ($("gen-pdf-frame")) $("gen-pdf-frame").src = "";
      });
    }
    if ($("div-general-expand-all")) {
      $("div-general-expand-all").addEventListener("click", () => {
        document.querySelectorAll("#div-general-list details").forEach((d) => { d.open = true; });
      });
    }
    if ($("div-general-collapse-all")) {
      $("div-general-collapse-all").addEventListener("click", () => {
        document.querySelectorAll("#div-general-list details").forEach((d) => { d.open = false; });
      });
    }
    if ($("div-alim-search")) {
      $("div-alim-search").addEventListener("input", () => renderAlimSyllabus());
    }
    document.querySelectorAll("[data-alim-part]").forEach((btn) => {
      btn.addEventListener("click", () => {
        alimPartFilter = btn.dataset.alimPart || "all";
        document.querySelectorAll("[data-alim-part]").forEach((b) => b.classList.toggle("btn-primary", b === btn));
        renderAlimSyllabus();
      });
    });
    if ($("alim-reader-close")) {
      $("alim-reader-close").addEventListener("click", () => $("div-alim-slide-reader").classList.add("hidden"));
    }
    if ($("alim-reader-prev")) {
      $("alim-reader-prev").addEventListener("click", () => {
        if (alimReaderChapter && alimReaderSlideIdx > 0) openAlimSlideDeck(alimReaderChapter.id, alimReaderSlideIdx - 1);
      });
    }
    if ($("alim-reader-next")) {
      $("alim-reader-next").addEventListener("click", () => {
        if (alimReaderChapter && alimReaderSlideIdx < alimReaderChapter.slides.length - 1) openAlimSlideDeck(alimReaderChapter.id, alimReaderSlideIdx + 1);
      });
    }

    $("btn-mode-slide").addEventListener("click", () => {
      state.checklistViewMode = "slide";
      renderChecklistTab();
    });
    $("btn-mode-grid").addEventListener("click", () => {
      state.checklistViewMode = "grid";
      renderChecklistTab();
    });

    $("open-40day-report-btn").addEventListener("click", () => {
      render40DayReport();
      $("report-40-section").classList.remove("hidden");
      $("report-40-section").scrollIntoView({ behavior: "smooth" });
    });
    $("close-40-report-btn").addEventListener("click", () => $("report-40-section").classList.add("hidden"));
    $("print-cert-btn").addEventListener("click", () => window.print());
    $("export-my-csv-btn").addEventListener("click", () => {
      const lines = ["Day,Waqt,Status,FirstTakbir,Time,DuaAfter,Kalima,Reason"];
      state.prayerLogs.forEach((r) => {
        const q = (v) => `"${csvSafe(v).replace(/"/g, '""')}"`;
        lines.push(`${r.day_number},${q(r.waqt)},${q(r.prayed_status)},${r.got_first_takbir},${q(r.prayed_time)},${r.dua_after},${r.kalima_tasbih},${q(r.description)}`);
      });
      const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "my-40-day-takbir.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    });

    $("calc-sunset").addEventListener("change", updateTahajjudCalc);
    $("calc-fajr").addEventListener("change", updateTahajjudCalc);

    const saveExtras = async () => {
      const targetDate = selectedChecklistDate();
      const existing = state.extras.find((e) => e.log_date === targetDate) || {};
      let s12 = {};
      try {
        s12 = typeof existing.sunnah_12_json === "string" ? JSON.parse(existing.sunnah_12_json || "{}") : (existing.sunnah_12 || {});
      } catch (e) {}
      const payload = {
        log_date: targetDate,
        fasting_type: $("extra-fasting").value,
        quran_pages: Number($("extra-quran").value || 0),
        journal_note: $("extra-journal").value,
        jumuah_kahf: $("jumuah-kahf").checked ? 1 : 0,
        jumuah_durood: $("jumuah-durood").checked ? 1 : 0,
        jumuah_early: $("jumuah-early").checked ? 1 : 0,
        sadaqah_done: $("extra-sadaqah-done").checked ? 1 : 0,
        sadaqah_note: $("extra-sadaqah-note").value,
        sunnah_12: s12,
      };
      const idx = state.extras.findIndex((e) => e.log_date === payload.log_date);
      const merged = Object.assign({}, existing, payload, { sunnah_12_json: JSON.stringify(s12) });
      if (idx >= 0) state.extras[idx] = merged;
      else state.extras.unshift(merged);
      await saveWithOfflineFallback("/api/extras/log", payload);
      renderExtrasForm();
      if (targetDate === selectedPrayerDate()) renderSunnah12();
      renderPersonalGoals();
    };
    $("save-extras-btn").addEventListener("click", saveExtras);
    ["jumuah-kahf", "jumuah-durood", "jumuah-early"].forEach((id) => $(id).addEventListener("change", saveExtras));

    $("qa-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/qa", {
          method: "POST",
          body: { title: $("qa-title").value.trim(), question_text: $("qa-body").value.trim() },
        });
        $("qa-title").value = "";
        $("qa-body").value = "";
        const qaRes = await api("/api/qa");
        state.qa = qaRes.questions || [];
        saveOfflineCache();
        renderCommunityTab();
        showToast(t("savedMsg"));
      } catch (err) {
        showToast(err.message);
      }
    });

    $("prayer-times-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const prayer_times = {
        fajr: $("pt-fajr").value,
        dhuhr: $("pt-dhuhr").value,
        asr: $("pt-asr").value,
        maghrib: $("pt-maghrib").value,
        isha: $("pt-isha").value,
      };
      try {
        await api("/api/settings/prayer-times", { method: "POST", body: { prayer_times } });
        state.user.prayer_times = prayer_times;
        saveOfflineCache();
        renderBanner();
        showToast(t("savedMsg"));
      } catch (err) {
        showToast(err.message);
      }
    });

    window.addEventListener("online", flushOfflineQueue);
    window.addEventListener("offline", updateSyncPill);
  }

  function registerPwaServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    let waitingWorker = null;
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    });
    if ($("sw-reload-btn")) {
      $("sw-reload-btn").addEventListener("click", () => {
        if (waitingWorker) {
          waitingWorker.postMessage({ type: "SKIP_WAITING" });
        } else {
          window.location.reload();
        }
      });
    }
    navigator.serviceWorker
      .register("sw.js")
      .then((reg) => {
        if (reg.waiting) {
          waitingWorker = reg.waiting;
          if ($("sw-update-bar")) $("sw-update-bar").classList.remove("hidden");
        }
        reg.addEventListener("updatefound", () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener("statechange", () => {
            if (nw.state === "installed" && navigator.serviceWorker.controller) {
              waitingWorker = nw;
              if ($("sw-update-bar")) $("sw-update-bar").classList.remove("hidden");
            }
          });
        });
      })
      .catch(() => {});
  }

  function applyHashTabIfPresent() {
    const hash = (window.location.hash || "").replace(/^#/, "").trim();
    if (["takbir", "checklist", "quran", "divisions", "library", "community"].includes(hash) && state.user) {
      switchTab(hash);
    }
  }

  async function init() {
    registerPwaServiceWorker();
    bindEvents();
    applyLanguage();
    updatePwaInstallVisibility();
    window.addEventListener("hashchange", applyHashTabIfPresent);

    if (state.token) {
      try {
        const cached = JSON.parse(localStorage.getItem("ft_offline_cache") || "null");
        if (cached && cached.user) {
          hydrateStateFromCache(cached);
          applyHashTabIfPresent();
          updateSyncPill();
        }
      } catch (cacheErr) {}
    }

    await loadBatches();
    if (state.token) {
      try {
        await loadAllData();
        applyHashTabIfPresent();
        await flushOfflineQueue();
      } catch (e) {
        if (e && e.status === 401) {
          localStorage.removeItem("ft_token");
          localStorage.removeItem("ft_offline_cache");
          state.token = "";
          state.user = null;
          document.documentElement.classList.remove("ft-has-token");
          $("auth-view").classList.remove("hidden");
          $("app-view").classList.add("hidden");
          $("mobile-nav").classList.add("hidden");
        } else {
          try {
            const cached = JSON.parse(localStorage.getItem("ft_offline_cache") || "null");
            if (cached && cached.user) {
              hydrateStateFromCache(cached);
              applyHashTabIfPresent();
              updateSyncPill();
            } else {
              document.documentElement.classList.remove("ft-has-token");
            }
          } catch (cacheErr) {
            document.documentElement.classList.remove("ft-has-token");
          }
        }
      }
    } else {
      document.documentElement.classList.remove("ft-has-token");
    }
    setInterval(renderBanner, 30000);
  }

  init();
})();
