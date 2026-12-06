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
    hadith: null,
    hadiths: [],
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
    hadithMeta: null,
    hadithBook: "bukhari",
    hadithSection: "1",
    hadithPage: 0,
    hadithSearch: "",
    hadithCache: {},
    zakatLive: null,
    personalGoals: loadStoredGoals(),
    deferredInstallPrompt: null,
    offlineQueue: JSON.parse(localStorage.getItem("ft_offline_queue") || "[]"),
  };

  let sharedAudioCtx = null;
  let checklistSyncTimers = {};
  let activeQuranAudio = null;
  let quranPlayAllAbort = false;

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
        hadith: state.hadith,
        hadiths: state.hadiths,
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
    state.hadith = cached.hadith || null;
    state.hadiths = cached.hadiths || (cached.hadith ? [cached.hadith] : []);
    state.resources = cached.resources || [];
    state.notices = cached.notices || [];
    state.feedback = cached.feedback || [];
    state.qa = cached.qa || [];
    state.leaderboard = cached.leaderboard || [];

    const offset = computeDayOffset(state.user.start_date);
    state.selectedDay40 = Math.min(40, offset);
    state.selectedMonth = Math.min(4, Math.floor((offset - 1) / 30) + 1);
    state.selectedDay30 = ((offset - 1) % 30) + 1;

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

  function updateSyncPill() {
    const pill = $("sync-pill");
    if (!navigator.onLine || state.offlineQueue.length > 0) {
      pill.className = "pill warn";
      pill.textContent = `${t("offline")}${state.offlineQueue.length ? ` (${state.offlineQueue.length})` : ""}`;
    } else {
      pill.className = "pill success";
      pill.textContent = t("online");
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

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", state.theme);
    $("theme-toggle").textContent = state.theme === "dark" ? t("lightMode") : t("darkMode");
    localStorage.setItem("ft_theme", state.theme);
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
    if ($("lbl-lib-notices-title")) $("lbl-lib-notices-title").textContent = t("libNoticesTitle");
    if ($("refresh-library-btn")) $("refresh-library-btn").textContent = t("syncLibraryBtn");
    if ($("lbl-quizzes-section")) $("lbl-quizzes-section").textContent = t("quizzesSectionTitle");
    if ($("lbl-hadith-books-title")) $("lbl-hadith-books-title").textContent = t("hadithBooksTitle");
    if ($("lbl-hadith-book-sel")) $("lbl-hadith-book-sel").textContent = t("hadithBookSelLabel");
    if ($("lbl-hadith-sec-sel")) $("lbl-hadith-sec-sel").textContent = t("hadithSecSelLabel");
    if ($("lbl-hadith-search")) $("lbl-hadith-search").textContent = t("hadithSearchLabel");
    if ($("lbl-curated-hadiths")) $("lbl-curated-hadiths").textContent = t("curatedHadithsTitle");
    if ($("lbl-class-att-title")) $("lbl-class-att-title").textContent = t("classAttTitle");
    if ($("btn-att-checkin")) $("btn-att-checkin").textContent = t("attCheckInBtn");
    if ($("btn-att-checkout")) $("btn-att-checkout").textContent = t("attCheckOutBtn");
    if ($("att-access-code")) $("att-access-code").placeholder = t("attCodePlaceholder");
    if ($("qmode-surah-btn")) $("qmode-surah-btn").textContent = t("qmodeSurah");
    if ($("qmode-ampara-btn")) $("qmode-ampara-btn").textContent = t("qmodeAmpara");
    if ($("qmode-qaida-btn")) $("qmode-qaida-btn").textContent = t("qmodeQaida");
    if ($("quran-play-surah-btn")) $("quran-play-surah-btn").textContent = t("playSurahAudio");
    if ($("quran-stop-audio-btn")) $("quran-stop-audio-btn").textContent = t("stopAudioBtn");
    $("show-login-btn").textContent = t("loginTab");
    $("show-register-btn").textContent = t("registerTab");
    $("lbl-login-contact").textContent = t("contactLabel");
    $("lbl-login-password").textContent = t("passwordLabel");
    $("btn-login-submit").textContent = t("loginBtn");
    $("demo-student-btn").textContent = t("demoLoginBtn");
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
    $("demo-hint").textContent = t("demoHint");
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

    $("tab-btn-takbir").textContent = t("tabTakbir");
    $("tab-btn-checklist").textContent = t("tabChecklist");
    if ($("tab-btn-quran")) $("tab-btn-quran").textContent = t("tabQuran");
    $("tab-btn-library").textContent = t("tabLibrary");
    $("tab-btn-community").textContent = t("tabCommunity");
    if ($("mnav-takbir")) $("mnav-takbir").textContent = t("mnavTakbir");
    if ($("mnav-checklist")) $("mnav-checklist").textContent = t("mnavChecklist");
    if ($("mnav-quran")) $("mnav-quran").textContent = t("mnavQuran");
    if ($("mnav-library")) $("mnav-library").textContent = t("mnavLibrary");
    if ($("mnav-community")) $("mnav-community").textContent = t("mnavCommunity");

    $("lbl-hadith-day").textContent = t("hadithDay");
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
    if ($("hadith-book-sel")) {
      const curB = $("hadith-book-sel").value || "bukhari";
      $("hadith-book-sel").innerHTML = Object.entries(HADITH_BOOKS_CONFIG)
        .map(([k, cfg]) => `<option value="${k}">${escapeHtml(bn ? cfg.bn : cfg.en)}</option>`)
        .join("");
      $("hadith-book-sel").value = curB;
    }
    if ($("hadith-prev-page")) $("hadith-prev-page").textContent = bn ? "◀ পূর্ববর্তী" : "◀ Prev";
    if ($("hadith-next-page")) $("hadith-next-page").textContent = bn ? "পরবর্তী ▶" : "Next ▶";
    if ($("hadith-search-inp")) $("hadith-search-inp").placeholder = bn ? "যেমন: নিয়ত, সালাত, ১..." : "e.g., intention, prayer, 1...";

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

  function renderHadith() {
    if (!state.hadith) return;
    $("hadith-text").textContent = state.hadith.text_bn || state.hadith.text_en;
    $("hadith-source").textContent = state.hadith.source_bn || state.hadith.source_en;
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
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <strong style="font-size:1.05rem;">${state.lang === "bn" ? w.bn : w.en}</strong>
              ${isLocked ? `<span class="pill gold">${t("prayerLockedBadge")}</span>` : `<span class="brand-subtitle">${t("prayerLockHint")}</span>`}
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <label for="${timeId}" class="brand-subtitle">${t("timeLabel")}</label>
              <input id="${timeId}" type="time" class="input waqt-time" style="min-height:36px; width:auto;" value="${escapeHtml(existing.prayed_time || "")}" ${isLocked ? "disabled" : ""} />
            </div>
          </div>
          <div class="status-chips">
            ${statuses
              .map(
                (st) => `<button type="button" class="chip-btn ${existing.prayed_status === st.key ? st.cls : ""}" data-status="${st.key}" data-takbir="${st.takbir}" data-cls="${st.cls}" ${isLocked ? "disabled" : ""}>${t(st.labelKey)}</button>`
              )
              .join("")}
          </div>
          <div style="display:flex; gap:16px; flex-wrap:wrap;">
            <label style="display:flex; align-items:center; gap:8px; cursor:${isLocked ? "not-allowed" : "pointer"};">
              <input type="checkbox" class="waqt-dua" ${existing.dua_after ? "checked" : ""} ${isLocked ? "disabled" : ""} />
              <span>${t("duaAfterLabel")}</span>
            </label>
            <label style="display:flex; align-items:center; gap:8px; cursor:${isLocked ? "not-allowed" : "pointer"};">
              <input type="checkbox" class="waqt-kalima" ${existing.kalima_tasbih ? "checked" : ""} ${isLocked ? "disabled" : ""} />
              <span>${t("kalimaLabel")}</span>
            </label>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:flex-start;">
            <input type="text" class="input waqt-desc" style="flex:1; min-width:min(220px, 100%);" placeholder="${escapeHtml(t("notePlaceholder"))}" value="${escapeHtml(existing.description || "")}" ${isLocked ? "disabled" : ""} />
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
    $("sunnah12-count").textContent = `${total} / 12`;
    $("sunnah12-checks").innerHTML = slots
      .map(
        (s) => `<label style="display:flex; align-items:center; gap:8px; cursor:pointer; padding:6px 10px; border-radius:8px; background:var(--bg-subtle);">
          <input type="checkbox" class="s12-chk" data-skey="${s.key}" ${s12[s.key] ? "checked" : ""} />
          <span>${state.lang === "bn" ? s.bn : s.en}</span>
        </label>`
      )
      .join("");

    $("sunnah12-checks").querySelectorAll(".s12-chk").forEach((chk) => {
      chk.addEventListener("change", async () => {
        s12[chk.dataset.skey] = chk.checked ? 1 : 0;
        const payload = {
          log_date: targetDate,
          fasting_type: ex.fasting_type || "none",
          quran_pages: Number(ex.quran_pages || 0),
          journal_note: ex.journal_note || "",
          jumuah_kahf: ex.jumuah_kahf ? 1 : 0,
          jumuah_durood: ex.jumuah_durood ? 1 : 0,
          jumuah_early: ex.jumuah_early ? 1 : 0,
          sadaqah_done: ex.sadaqah_done ? 1 : 0,
          sadaqah_note: ex.sadaqah_note || "",
          sunnah_12: s12,
        };
        const idx = state.extras.findIndex((e) => e.log_date === targetDate);
        const updated = Object.assign({}, ex, payload, { sunnah_12_json: JSON.stringify(s12) });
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
      const h = cnt === 0 ? 8 : Math.round((cnt / 5) * 76);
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
    const todayCompleted = state.checklistLogs.filter(
      (r) => r.month_number === state.selectedMonth && r.day_of_month === state.selectedDay30 && r.completed === 1
    ).length;
    $("checklist-progress-label").textContent = `${t("monthLabel")} ${state.selectedMonth} • ${t("dayOfMonthLabel")} ${state.selectedDay30}: ${todayCompleted} / ${state.checklistItems.length}`;
    const pct = state.checklistItems.length ? Math.round((todayCompleted / state.checklistItems.length) * 100) : 0;
    $("checklist-progress-bar").style.width = `${pct}%`;

    const activeDayBtn = $("day30-strip").querySelector(`[data-day30="${state.selectedDay30}"]`);
    if (activeDayBtn) {
      const spans = activeDayBtn.querySelectorAll("span");
      if (spans[1]) spans[1].textContent = `${todayCompleted}/25`;
      activeDayBtn.classList.toggle("complete", todayCompleted >= 20);
    }
  }

  function renderChecklistTab() {
    // Month 1..4 selector
    const ms = $("month-selector");
    ms.innerHTML = [1, 2, 3, 4]
      .map(
        (m) =>
          `<button type="button" class="btn btn-sm ${state.selectedMonth === m ? "btn-primary" : ""}" data-month="${m}">${t("monthLabel")} ${m}</button>`
      )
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
      dhtml += `<button type="button" class="day-btn ${state.selectedDay30 === d ? "active" : ""} ${doneCnt >= 20 ? "complete" : ""}" data-day30="${d}">
        <span>${d}</span>
        <span style="font-size:0.68rem; opacity:0.8;">${doneCnt}/25</span>
      </button>`;
    }
    dstrip.innerHTML = dhtml;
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
              <div style="font-weight:500;">${escapeHtml(title)}</div>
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

  function splitArabicChunks(text, maxLen = 155) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) return [];
    const words = clean.split(" ");
    const chunks = [];
    let cur = "";
    for (const w of words) {
      if ((cur ? cur + " " + w : w).length <= maxLen) {
        cur = cur ? cur + " " + w : w;
      } else {
        if (cur) chunks.push(cur);
        cur = w.length > maxLen ? w.slice(0, maxLen) : w;
      }
    }
    if (cur) chunks.push(cur);
    return chunks;
  }

  function speakFallbackTts(text) {
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = "ar-SA";
        utter.rate = 0.85;
        window.speechSynthesis.speak(utter);
      } catch (e) {}
    }
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
        sharedAudioCtx = new AudioCtx();
      }
      if (sharedAudioCtx.state === "suspended") {
        sharedAudioCtx.resume().catch(() => {});
      }
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = "sine";
      osc.frequency.value = 528;
      gain.gain.setValueAtTime(0.04, sharedAudioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, sharedAudioCtx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start();
      osc.stop(sharedAudioCtx.currentTime + 0.25);
    } catch (e) {}
  }

  async function speakDua(text, mp3Override) {
    const clean = String(text || "").trim();
    if (!clean && !mp3Override) return;
    stopQuranAudio();
    quranPlayAllAbort = false;
    if (mp3Override && navigator.onLine) {
      if ($("quran-stop-audio-btn")) $("quran-stop-audio-btn").classList.remove("hidden");
      const directOk = await new Promise((resolve) => {
        const audio = new Audio(mp3Override);
        activeQuranAudio = audio;
        audio.onended = () => resolve(true);
        audio.onerror = () => resolve(false);
        audio.play().catch(() => resolve(false));
      });
      if ($("quran-stop-audio-btn") && !quranPlayAllAbort) $("quran-stop-audio-btn").classList.add("hidden");
      if (directOk || quranPlayAllAbort) return;
    }
    const chunks = splitArabicChunks(clean, 155);
    if (!navigator.onLine || !chunks.length) {
      speakFallbackTts(clean);
      return;
    }
    if ($("quran-stop-audio-btn")) $("quran-stop-audio-btn").classList.remove("hidden");
    try {
      for (const ch of chunks) {
        if (quranPlayAllAbort) break;
        const ok = await new Promise((resolve) => {
          const url = `${API_BASE}/api/tts?lang=ar&q=${encodeURIComponent(ch)}`;
          const audio = new Audio(url);
          audio.preservesPitch = false;
          audio.playbackRate = 0.80;
          activeQuranAudio = audio;
          audio.onended = () => resolve(true);
          audio.onerror = () => resolve(false);
          audio.play().catch(() => resolve(false));
        });
        if (!ok) {
          if (!quranPlayAllAbort) speakFallbackTts(clean);
          break;
        }
      }
    } finally {
      if ($("quran-stop-audio-btn") && !quranPlayAllAbort) {
        $("quran-stop-audio-btn").classList.add("hidden");
      }
    }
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
    quranPlayAllAbort = true;
    if (activeQuranAudio) {
      try {
        activeQuranAudio.pause();
        activeQuranAudio.src = "";
      } catch (e) {}
      activeQuranAudio = null;
    }
    if ("speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    if ($("quran-stop-audio-btn")) $("quran-stop-audio-btn").classList.add("hidden");
  }

  function buildMaleQariUrls(globalNumber, refStr) {
    const qari = $("quran-qari-select")?.value || "husary";
    const urls = [];
    const parts = String(refStr || "").split(":");
    const pad3 = (v) => String(v).padStart(3, "0");
    if (parts.length === 2 && Number(parts[0]) > 0 && Number(parts[1]) > 0) {
      const s3 = pad3(parts[0]);
      const a3 = pad3(parts[1]);
      if (qari === "husary") {
        urls.push(`https://everyayah.com/data/Husary_Muallim_128kbps/${s3}${a3}.mp3`);
        if (globalNumber) urls.push(`https://cdn.islamic.network/quran/audio/128/ar.husary/${globalNumber}.mp3`);
      } else if (qari === "minshawi") {
        urls.push(`https://everyayah.com/data/Minshawy_Murattal_128kbps/${s3}${a3}.mp3`);
        if (globalNumber) urls.push(`https://cdn.islamic.network/quran/audio/128/ar.minshawi/${globalNumber}.mp3`);
      } else {
        if (globalNumber) urls.push(`https://cdn.islamic.network/quran/audio/128/ar.alafasy/${globalNumber}.mp3`);
        urls.push(`https://everyayah.com/data/Alafasy_128kbps/${s3}${a3}.mp3`);
      }
      urls.push(`https://everyayah.com/data/Alafasy_128kbps/${s3}${a3}.mp3`);
      urls.push(`https://everyayah.com/data/Husary_64kbps/${s3}${a3}.mp3`);
    } else if (globalNumber) {
      urls.push(`https://cdn.islamic.network/quran/audio/128/ar.alafasy/${globalNumber}.mp3`);
      urls.push(`https://cdn.islamic.network/quran/audio/128/ar.husary/${globalNumber}.mp3`);
    }
    return urls;
  }

  function playAyahMp3OrTts(globalNumber, fallbackArabic, refStr) {
    return new Promise((resolve) => {
      const urls = navigator.onLine ? buildMaleQariUrls(globalNumber, refStr) : [];
      const tryNext = (idx) => {
        if (quranPlayAllAbort) {
          resolve(false);
          return;
        }
        if (idx >= urls.length) {
          speakDua(fallbackArabic || "");
          setTimeout(() => resolve(true), 2200);
          return;
        }
        if (activeQuranAudio) {
          try { activeQuranAudio.pause(); } catch (e) {}
        }
        const audio = new Audio(urls[idx]);
        activeQuranAudio = audio;
        if ($("quran-stop-audio-btn")) $("quran-stop-audio-btn").classList.remove("hidden");
        audio.onended = () => resolve(true);
        audio.onerror = () => tryNext(idx + 1);
        audio.play().catch(() => tryNext(idx + 1));
      };
      tryNext(0);
    });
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
          <p class="arabic-text" style="margin:0;">${escapeHtml(item.ar)}</p>
          <p style="margin:0; font-weight:500; color:var(--accent-primary);">${t("pronunciationLabel")} ${escapeHtml(item.tr)}</p>
          <p style="margin:0; color:var(--text-secondary);">${t("meaningLabel")} ${escapeHtml(item.meaning)}</p>
        </div>`
      )
      .join("");
    box.querySelectorAll(".play-ayah-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopQuranAudio();
        playAyahMp3OrTts(Number(btn.dataset.gnum || 0), btn.dataset.ar, btn.dataset.ref);
      });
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

  function renderAmparaAndQaida() {
    const bn = state.lang === "bn";
    if ($("ampara-surahs-grid")) {
      const amparaList = (window.QURAN_114_SURAHS || []).filter((s) => s[0] >= 78);
      $("ampara-surahs-grid").innerHTML = amparaList
        .map(
          (s) => `<button type="button" class="btn btn-sm ampara-chip" data-surah="${s[0]}" style="justify-content:flex-start; text-align:left;">
            <span><strong>${s[0]}.</strong> ${escapeHtml(bn ? s[1] : s[2])} <small style="opacity:0.75;">(${s[3]})</small></span>
          </button>`
        )
        .join("");
      $("ampara-surahs-grid").querySelectorAll(".ampara-chip").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sNum = Number(btn.dataset.surah);
          if ($("quran-surah-select")) $("quran-surah-select").value = String(sNum);
          setQuranMode("surah");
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
      const lessons = [
        {
          title: bn ? "পাঠ ১: আরবি ২৯টি মূল হরফ (ক্লিক করে শুনুন)" : "Lesson 1: 29 Arabic Letters (Tap to Listen)",
          html: `<div style="display:flex; flex-wrap:wrap; gap:6px;">${letters
            .map(
              ([ar, label, speak, mp3]) => `<button type="button" class="btn btn-sm qaida-speak-btn" data-ar="${speak}" data-mp3="${qaidaBase}${mp3}" style="min-width:68px; font-family:'Amiri',serif; font-size:1.12rem;">${ar} <small style="font-family:inherit; font-size:0.74rem; opacity:0.85;">${label}</small></button>`
            )
            .join("")}</div>`,
        },
        {
          title: bn ? "পাঠ ২: হরকত — যবর (بَ), যের (بِ), পেশ (بُ)" : "Lesson 2: Harakat — Fatha (بَ), Kasra (بِ), Damma (بُ)",
          html: `<div style="display:flex; flex-wrap:wrap; gap:8px;">
            <button type="button" class="btn btn-sm qaida-speak-btn" data-ar="بَ بِ بُ">بَ بِ بُ (বা বি বু)</button>
            <button type="button" class="btn btn-sm qaida-speak-btn" data-ar="تَ تِ تُ">تَ تِ تُ (তা তি তু)</button>
            <button type="button" class="btn btn-sm qaida-speak-btn" data-ar="كَتَبَ">كَتَبَ (কাতাবা)</button>
            <button type="button" class="btn btn-sm qaida-speak-btn" data-ar="عَلِمَ">عَلِمَ (আলিমা)</button>
          </div>`,
        },
        {
          title: bn ? "পাঠ ৩: তানভীন (بً بٍ بٌ), সাকিন (أَبْ) ও তাশদীদ (رَبِّ)" : "Lesson 3: Tanwin (بً بٍ بٌ), Sukun (أَبْ) & Shaddah (رَبِّ)",
          html: `<div style="display:flex; flex-wrap:wrap; gap:8px;">
            <button type="button" class="btn btn-sm qaida-speak-btn" data-ar="بً بٍ بٌ">بً بٍ بٌ (বান বিন বুন)</button>
            <button type="button" class="btn btn-sm qaida-speak-btn" data-ar="أَبْ إِبْ أُبْ">أَبْ إِبْ أُبْ (সাকিন)</button>
            <button type="button" class="btn btn-sm qaida-speak-btn" data-ar="رَبِّ تَبَّ">رَبِّ • تَبَّ (তাশদীদ)</button>
          </div>`,
        },
        {
          title: bn ? "পাঠ ৪: মাদ্দ (দীর্ঘ উচ্চারণ) ও সাধারণ যুক্তাক্ষর" : "Lesson 4: Madd (Elongation) & Practice Words",
          html: `<div style="display:flex; flex-wrap:wrap; gap:8px;">
            <button type="button" class="btn btn-sm qaida-speak-btn" data-ar="بَا بِي بُو">بَا بِي بُو (বা- বী- বূ-)</button>
            <button type="button" class="btn btn-sm qaida-speak-btn" data-ar="قَالَ يَقُولُ قِيلَ">قَالَ • يَقُولُ • قِيلَ</button>
            <button type="button" class="btn btn-sm qaida-speak-btn" data-ar="إِيَّاكَ نَعْبُدُ" data-mp3="https://audio.qurancdn.com/wbw/001_005_001.mp3">إِيَّاكَ نَعْبُدُ</button>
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
        btn.addEventListener("click", () => speakDua(btn.dataset.ar, btn.dataset.mp3 || ""));
      });
    }
  }

  function setQuranMode(mode) {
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
    document.querySelectorAll(".zakat-in").forEach((inp) => (inp.oninput = calcZakat));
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
    if ($("z-nisab") && chosenVal > 0) {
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

  function renderLibraryTab(skipNetwork = false) {
    // All 114 Surahs selector
    const sel = $("quran-surah-select");
    if (!sel.options.length) {
      populateQuranSurahSelect();
    }
    if (!sel.dataset.bound) {
      sel.dataset.bound = "1";
      sel.addEventListener("change", () => {
        stopQuranAudio();
        setQuranMode("surah");
        loadSurahReader(Number(sel.value));
      });
    }
    if (!skipNetwork) {
      loadSurahReader(Number(sel.value || 1));
    } else if (state.surahCache[Number(sel.value || 1)]) {
      const num = Number(sel.value || 1);
      renderCachedSurah(num, state.surahCache[num], OFFLINE_SURAHS[num]);
    }
    renderAmparaAndQaida();
    setQuranMode(state.quranMode || "surah");
    renderHistoryAndZakat(skipNetwork);

    // Duas
    $("duas-list").innerHTML = state.duas
      .map(
        (d) => `
      <article class="card card-sm stack-sm">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong>${escapeHtml(state.lang === "bn" ? d.title_bn : d.title_en)}</strong>
          <span class="pill gold">${escapeHtml(state.lang === "bn" ? d.when_bn : d.when_en)}</span>
        </div>
        <p class="arabic-text" style="margin:0;">${escapeHtml(d.arabic_text)}</p>
        <p style="margin:0; font-size:0.9rem; color:var(--text-secondary);">${escapeHtml(d.transliteration_bn)}</p>
        <p style="margin:0; font-size:0.9rem;">${escapeHtml(state.lang === "bn" ? d.meaning_bn : d.meaning_en)}</p>
        <div>
          <button type="button" class="btn btn-sm play-dua-btn" data-arabic="${escapeHtml(d.arabic_text)}">${t("listenBtn")}</button>
        </div>
      </article>`
      )
      .join("");

    $("duas-list").querySelectorAll(".play-dua-btn").forEach((btn) => {
      btn.addEventListener("click", () => speakDua(btn.dataset.arabic));
    });

    // Dedicated Notices Card in Library
    if ($("lib-notices-list")) {
      $("lib-notices-list").innerHTML = state.notices.length
        ? state.notices
            .map(
              (n) => `
          <div class="card card-sm stack-sm" style="background:var(--accent-gold-soft);">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
              <strong>${escapeHtml(state.lang === "bn" ? n.title_bn : n.title_en)}</strong>
              <small style="color:var(--text-muted);">${escapeHtml(n.created_at)}</small>
            </div>
            <p style="margin:0;">${escapeHtml(state.lang === "bn" ? n.body_bn : n.body_en)}</p>
          </div>`
            )
            .join("")
        : `<p style="margin:0; color:var(--text-muted);">${t("noNoticesMsg")}</p>`;
    }

    // Dedicated Quizzes Card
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

    // Curated daily Hadiths + Full 8-Book Arabic+Bengali Hadith Reader
    if ($("hadiths-count-pill")) $("hadiths-count-pill").textContent = state.lang === "bn" ? "৮টি পূর্ণাঙ্গ গ্রন্থ" : "8 Hadith Books";
    if ($("hadiths-library-list")) {
      const hList = state.hadiths && state.hadiths.length ? state.hadiths : (state.hadith ? [state.hadith] : []);
      $("hadiths-library-list").innerHTML = hList
        .map(
          (h) => `
        <article class="card card-sm stack-sm" style="background:var(--bg-subtle);">
          <p style="margin:0; line-height:1.6;">“${escapeHtml(h.text_bn || h.text_en)}”</p>
          <span class="pill gold">${escapeHtml(h.source_bn || h.source_en)}</span>
        </article>`
        )
        .join("");
    }
    if (!skipNetwork) {
      initHadithBooksReader();
    } else {
      renderHadithBookList();
    }
  }

  const HADITH_BOOKS_CONFIG = {
    bukhari: { bn: "সহীহ আল-বুখারী", en: "Sahih al-Bukhari (Bengali + Arabic)", hasBn: true },
    muslim: { bn: "সহীহ মুসলিম", en: "Sahih Muslim (Bengali + Arabic)", hasBn: true },
    abudawud: { bn: "সুনান আবু দাউদ", en: "Sunan Abu Dawud (Bengali + Arabic)", hasBn: true },
    tirmidhi: { bn: "জামে আত-তিরমিযী", en: "Jami at-Tirmidhi (Bengali + Arabic)", hasBn: true },
    nasai: { bn: "সুনান আন-নাসায়ী", en: "Sunan an-Nasa'i (Bengali + Arabic)", hasBn: true },
    ibnmajah: { bn: "সুনান ইবনে মাজাহ", en: "Sunan Ibn Majah (Bengali + Arabic)", hasBn: true },
    malik: { bn: "মুয়াত্তা ইমাম মালিক", en: "Muwatta Malik (Bengali + Arabic)", hasBn: true },
    nawawi: { bn: "ইমাম নাওয়াওয়ীর ৪০ হাদিস", en: "40 Hadith Nawawi (Bengali + Arabic)", hasBn: true },
  };

  async function initHadithBooksReader() {
    if (!$("hadith-book-sel") || !$("hadith-book-list")) return;
    if (!state.hadithMeta) {
      try {
        const cached = JSON.parse(localStorage.getItem("ft_hadith_info_v1") || "null");
        if (cached && cached.bukhari) state.hadithMeta = cached;
      } catch (e) {}
      if (!state.hadithMeta && navigator.onLine) {
        try {
          const res = await fetch("https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/info.json");
          if (res.ok) {
            state.hadithMeta = await res.json();
            localStorage.setItem("ft_hadith_info_v1", JSON.stringify(state.hadithMeta));
          }
        } catch (e) {}
      }
    }
    populateHadithSectionsSelect(state.hadithBook || "bukhari");
    await loadHadithSection(state.hadithBook || "bukhari", state.hadithSection || "1");
  }

  function populateHadithSectionsSelect(book) {
    const sel = $("hadith-section-sel");
    if (!sel) return;
    const secs = state.hadithMeta?.[book]?.metadata?.sections || { "1": "Chapter 1" };
    const entries = Object.entries(secs).filter(([k, name]) => Number(k) > 0 && name);
    const list = entries.length ? entries : [["1", "Section 1"]];
    sel.innerHTML = list
      .map(([k, name]) => `<option value="${escapeHtml(k)}">${escapeHtml(k)}. ${escapeHtml(name)}</option>`)
      .join("");
    if (list.some(([k]) => k === state.hadithSection)) {
      sel.value = state.hadithSection;
    } else {
      state.hadithSection = list[0][0];
      sel.value = state.hadithSection;
    }
  }

  async function loadHadithSection(book, sec) {
    const listEl = $("hadith-book-list");
    const statusEl = $("hadith-book-status");
    const bn = state.lang === "bn";
    if (!listEl) return;
    const key = `${book}:${sec}`;
    if (!state.hadithCache[key]) {
      if (statusEl) statusEl.textContent = bn ? "হাদিস অধ্যায় লোড হচ্ছে..." : "Loading hadiths...";
      if (!navigator.onLine) {
        listEl.innerHTML = `<p class="brand-subtitle">${bn ? "পূর্ণাঙ্গ হাদিস বই দেখতে ইন্টারনেট সংযোগ চালু করুন।" : "Connect to internet to load full hadith chapters."}</p>`;
        return;
      }
      try {
        const cfg = HADITH_BOOKS_CONFIG[book] || { hasBn: false };
        const base = "https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions";
        const reqs = [
          fetch(`${base}/ara-${book}/sections/${sec}.json`).then((r) => (r.ok ? r.json() : null)),
          fetch(`${base}/eng-${book}/sections/${sec}.json`).then((r) => (r.ok ? r.json() : null)),
          cfg.hasBn ? fetch(`${base}/ben-${book}/sections/${sec}.json`).then((r) => (r.ok ? r.json() : null)) : Promise.resolve(null),
        ];
        const [araJ, engJ, benJ] = await Promise.all(reqs);
        const arArr = araJ?.hadiths || [];
        const enArr = engJ?.hadiths || [];
        const bnArr = benJ?.hadiths || [];
        const len = Math.max(arArr.length, enArr.length, bnArr.length);
        const combined = [];
        for (let i = 0; i < len; i++) {
          const a = arArr[i] || {};
          const e = enArr[i] || {};
          const b = bnArr[i] || {};
          combined.push({
            num: b.hadithnumber || e.hadithnumber || a.hadithnumber || i + 1,
            ar: a.text || "",
            bn: b.text || "",
            en: e.text || "",
            grades: (e.grades && e.grades.length ? e.grades : b.grades) || [],
          });
        }
        state.hadithCache[key] = combined;
      } catch (e) {
        if (statusEl) statusEl.textContent = bn ? "লোড করতে সমস্যা হয়েছে" : "Failed to load chapter";
        return;
      }
    }
    renderHadithBookList();
  }

  function renderHadithBookList() {
    const listEl = $("hadith-book-list");
    const statusEl = $("hadith-book-status");
    const pagePill = $("hadith-page-pill");
    if (!listEl) return;
    const bn = state.lang === "bn";
    const key = `${state.hadithBook}:${state.hadithSection}`;
    const all = state.hadithCache[key] || [];
    const q = (state.hadithSearch || "").trim().toLowerCase();
    const filtered = q
      ? all.filter(
          (h) =>
            String(h.num).includes(q) ||
            (h.bn || "").toLowerCase().includes(q) ||
            (h.en || "").toLowerCase().includes(q) ||
            (h.ar || "").includes(q)
        )
      : all;
    const perPage = 10;
    const maxPage = Math.max(0, Math.ceil(filtered.length / perPage) - 1);
    if (state.hadithPage > maxPage) state.hadithPage = maxPage;
    if (state.hadithPage < 0) state.hadithPage = 0;
    const slice = filtered.slice(state.hadithPage * perPage, (state.hadithPage + 1) * perPage);
    const bookTitle = HADITH_BOOKS_CONFIG[state.hadithBook]?.[bn ? "bn" : "en"] || state.hadithBook;
    if (statusEl) {
      statusEl.textContent = bn
        ? `${bookTitle} • অধ্যায় ${state.hadithSection} • মোট ${filtered.length}টি হাদিস`
        : `${bookTitle} • Chapter ${state.hadithSection} • ${filtered.length} Hadiths`;
    }
    if (pagePill) {
      pagePill.textContent = bn ? `পৃষ্ঠা ${state.hadithPage + 1}/${maxPage + 1}` : `Page ${state.hadithPage + 1}/${maxPage + 1}`;
    }
    if (!slice.length) {
      listEl.innerHTML = `<p class="brand-subtitle">${bn ? "এই অনুসন্ধানে কোনো হাদিস পাওয়া যায়নি।" : "No hadiths matched your filter."}</p>`;
      return;
    }
    listEl.innerHTML = slice
      .map((h) => {
        const gradeBadge = h.grades?.[0]?.grade ? `<span class="pill success">${escapeHtml(h.grades[0].grade)}</span>` : "";
        return `
          <article class="card card-sm stack-sm" style="background:var(--bg-subtle);">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
              <span class="pill gold">${escapeHtml(bookTitle)} #${escapeHtml(String(h.num))}</span>
              <div style="display:flex; gap:6px; align-items:center;">
                ${gradeBadge}
                ${h.ar ? `<button type="button" class="btn btn-sm hadith-speak-btn" data-ar="${escapeHtml(h.ar)}">▶ ${bn ? "আরবি শুনুন" : "Listen"}</button>` : ""}
              </div>
            </div>
            ${h.ar ? `<p dir="rtl" lang="ar" style="margin:0; font-family:'Amiri',serif; font-size:1.25rem; line-height:1.9;">${escapeHtml(h.ar)}</p>` : ""}
            ${h.bn ? `<p style="margin:0; line-height:1.65;"><strong>অর্থ ও অনুবাদ:</strong> ${escapeHtml(h.bn)}</p>` : ""}
          </article>`;
      })
      .join("");
    listEl.querySelectorAll(".hadith-speak-btn").forEach((btn) => {
      btn.addEventListener("click", () => speakDua(btn.dataset.ar));
    });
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
              ${r.explanation_bn ? `<small style="color:var(--text-muted);">${escapeHtml(state.lang === "bn" ? r.explanation_bn : r.explanation_en)}</small>` : ""}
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
    $("notices-list").innerHTML = state.notices
      .map(
        (n) => `
      <div class="card card-sm stack-sm" style="background:var(--accent-gold-soft);">
        <strong>${escapeHtml(state.lang === "bn" ? n.title_bn : n.title_en)}</strong>
        <p style="margin:0;">${escapeHtml(state.lang === "bn" ? n.body_bn : n.body_en)}</p>
        <small style="color:var(--text-muted);">${escapeHtml(n.created_at)}</small>
      </div>`
      )
      .join("");

    $("feedback-list").innerHTML = state.feedback
      .map(
        (f) => `
      <div class="card card-sm stack-sm" style="background:var(--accent-primary-soft);">
        <strong>${escapeHtml(f.admin_name)}</strong>
        <p style="margin:0;">${escapeHtml(f.message)}</p>
        <small style="color:var(--text-muted);">${escapeHtml(f.created_at)}</small>
      </div>`
      )
      .join("");

    $("leaderboard-list").innerHTML = state.leaderboard
      .map(
        (u, idx) => `
      <div class="card card-sm" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <div><strong>#${idx + 1} ${escapeHtml(u.name)}</strong> <span class="brand-subtitle">(${state.lang === "bn" ? "রোল" : "Roll"}: ${escapeHtml(u.roll)})</span></div>
        <span class="pill success">${u.takbir_count} ${t("takbirUnit")} • ${u.checklist_count} ${t("deedsUnit")}</span>
      </div>`
      )
      .join("");

    $("qa-list").innerHTML = state.qa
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
      .join("");

    const pt = state.user?.prayer_times || {};
    $("pt-fajr").value = pt.fajr || "05:15";
    $("pt-dhuhr").value = pt.dhuhr || "13:15";
    $("pt-asr").value = pt.asr || "16:15";
    $("pt-maghrib").value = pt.maghrib || "17:25";
    $("pt-isha").value = pt.isha || "19:30";
  }

  function renderClassAttendanceCard() {
    const pill = $("class-att-status-pill");
    const modePill = $("class-att-mode-pill");
    const detail = $("class-att-detail");
    const codeInput = $("att-access-code");
    const toggleBtn = $("btn-att-toggle-code");
    const bn = state.lang === "bn";
    const att = state.attendance;
    if (!pill || !detail) return;
    if (modePill) {
      modePill.className = `pill ${state.attendanceSessionActive ? "gold" : "success"}`;
      modePill.textContent = state.attendanceSessionActive
        ? (bn ? "ক্লাস কোড সক্রিয়" : "Code Mode Active")
        : (bn ? "স্বয়ংক্রিয় ১-ট্যাপ" : "Auto 1-Tap");
    }
    if (codeInput) {
      if (state.attendanceSessionActive) {
        codeInput.classList.remove("hidden");
        codeInput.placeholder = bn ? "ক্লাস কোড (যেমন: 4821)" : "Classroom code (e.g. 4821)";
      }
    }
    if (toggleBtn) {
      toggleBtn.classList.toggle("hidden", state.attendanceSessionActive);
      toggleBtn.textContent = bn ? "কোড থাকলে দিন" : "Have Code?";
    }
    if (!att) {
      pill.className = "pill";
      pill.textContent = bn ? "আজ এখনো প্রবেশ করেননি" : "Not Checked In";
      detail.textContent = state.attendanceSessionActive
        ? (bn ? "বোর্ডে দেওয়া কোড লিখে Check-In ও ক্লাস শেষে Check-Out করুন।" : "Enter board code to Check-In and Check-Out.")
        : (bn ? "স্বয়ংক্রিয় হাজিরা চালু: সরাসরি 'ক্লাসে প্রবেশ (Check-In)' বাটনে ট্যাপ করুন।" : "Auto Attendance: Just tap Check-In when class starts.");
      return;
    }
    if (att.check_out_at) {
      pill.className = "pill success";
      pill.textContent = bn ? "হাজিরা সম্পন্ন" : "Completed";
      detail.textContent = `${bn ? "প্রবেশ" : "In"}: ${att.check_in_at} • ${bn ? "প্রস্থান" : "Out"}: ${att.check_out_at}`;
    } else {
      pill.className = "pill gold";
      pill.textContent = bn ? "ক্লাসে উপস্থিত" : "Checked In";
      detail.textContent = `${bn ? "প্রবেশ সময়" : "Checked In"}: ${att.check_in_at} (${bn ? "ক্লাস শেষে প্রস্থান চাপুন" : "Tap Check-Out after class"})`;
    }
  }

  async function loadTodayAttendance() {
    try {
      const res = await api("/api/attendance/today");
      state.attendance = res.attendance || null;
      state.attendanceSessionActive = !!res.active_session_exists;
      renderClassAttendanceCard();
    } catch (e) {}
  }

  function renderAll(skipNetwork = false) {
    renderProfileUI();
    renderBanner();
    renderHadith();
    renderTakbirTab();
    renderClassAttendanceCard();
    renderChecklistTab();
    renderLibraryTab(skipNetwork);
    renderCommunityTab();
  }

  async function refreshLibraryData(showFeedback = false) {
    if (!state.token || !navigator.onLine) return;
    try {
      const [resRes, noticesRes, hadithRes, duasRes, fbRes] = await Promise.all([
        api("/api/resources"),
        api("/api/notices"),
        api("/api/hadith-of-the-day"),
        api("/api/duas"),
        api("/api/feedback"),
      ]);
      state.resources = resRes.resources || [];
      state.notices = noticesRes.notices || [];
      state.hadith = hadithRes.hadith;
      state.hadiths = hadithRes.all || (hadithRes.hadith ? [hadithRes.hadith] : []);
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
    const [meRes, prayersRes, itemsRes, clRes, exRes, duasRes, hadithRes, resRes, noticesRes, fbRes, qaRes, lbRes, attRes] =
      await Promise.all([
        api("/api/me"),
        api("/api/prayers"),
        api("/api/checklist/items"),
        api("/api/checklist"),
        api("/api/extras"),
        api("/api/duas"),
        api("/api/hadith-of-the-day"),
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
    state.hadith = hadithRes.hadith;
    state.hadiths = hadithRes.all || (hadithRes.hadith ? [hadithRes.hadith] : []);
    state.resources = resRes.resources || [];
    state.notices = noticesRes.notices || [];
    state.feedback = fbRes.feedback || [];
    state.qa = qaRes.questions || [];
    state.leaderboard = lbRes.leaderboard || [];
    state.attendance = attRes.attendance || null;
    state.attendanceSessionActive = !!attRes.active_session_exists;

    const offset = computeDayOffset(state.user.start_date);
    state.selectedDay40 = Math.min(40, offset);
    state.selectedMonth = Math.min(4, Math.floor((offset - 1) / 30) + 1);
    state.selectedDay30 = ((offset - 1) % 30) + 1;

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
      $("reg-batch").innerHTML = state.batches
        .map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`)
        .join("");
    } catch (e) {}
  }

  function switchTab(tabName) {
    ["takbir", "checklist", "quran", "library", "community"].forEach((name) => {
      const panel = $(`panel-${name}`);
      if (panel) panel.classList.toggle("hidden", name !== tabName);
      document.querySelectorAll(`[data-tab="${name}"]`).forEach((b) => {
        const active = name === tabName;
        b.classList.toggle("active", active);
        if (b.getAttribute("role") === "tab") {
          b.setAttribute("aria-selected", active ? "true" : "false");
        }
      });
    });
    if (tabName === "quran") {
      initHadithBooksReader();
    }
    if (tabName === "library" || tabName === "community") {
      refreshLibraryData(false);
    }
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

    $("demo-student-btn").addEventListener("click", async () => {
      $("login-contact").value = "01700000001";
      $("login-password").value = "123456";
      $("login-form").dispatchEvent(new Event("submit"));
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
    });

    $("install-app-btn").addEventListener("click", async () => {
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
      try {
        await api("/api/auth/logout", { method: "POST" });
      } catch (e) {}
      state.token = "";
      state.user = null;
      state.pendingAvatarUrl = undefined;
      localStorage.removeItem("ft_token");
      localStorage.removeItem("ft_offline_cache");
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
      btn.addEventListener("click", () => setQuranMode(btn.dataset.qmode));
    });

    if ($("quran-stop-audio-btn")) {
      $("quran-stop-audio-btn").addEventListener("click", stopQuranAudio);
    }

    if ($("hadith-book-sel")) {
      $("hadith-book-sel").addEventListener("change", () => {
        state.hadithBook = $("hadith-book-sel").value;
        state.hadithPage = 0;
        populateHadithSectionsSelect(state.hadithBook);
        loadHadithSection(state.hadithBook, state.hadithSection);
      });
    }
    if ($("hadith-section-sel")) {
      $("hadith-section-sel").addEventListener("change", () => {
        state.hadithSection = $("hadith-section-sel").value;
        state.hadithPage = 0;
        loadHadithSection(state.hadithBook, state.hadithSection);
      });
    }
    if ($("hadith-search-inp")) {
      $("hadith-search-inp").addEventListener("input", () => {
        state.hadithSearch = $("hadith-search-inp").value;
        state.hadithPage = 0;
        renderHadithBookList();
      });
    }
    if ($("hadith-prev-page")) {
      $("hadith-prev-page").addEventListener("click", () => {
        if (state.hadithPage > 0) {
          state.hadithPage -= 1;
          renderHadithBookList();
        }
      });
    }
    if ($("hadith-next-page")) {
      $("hadith-next-page").addEventListener("click", () => {
        state.hadithPage += 1;
        renderHadithBookList();
      });
    }
    if ($("z-nisab-standard")) {
      $("z-nisab-standard").addEventListener("change", () => loadLiveZakatNisab(false));
    }
    if ($("z-refresh-nisab-btn")) {
      $("z-refresh-nisab-btn").addEventListener("click", () => loadLiveZakatNisab(true));
    }

    if ($("quran-play-surah-btn")) {
      $("quran-play-surah-btn").addEventListener("click", async () => {
        const sNum = Number($("quran-surah-select")?.value || 1);
        setQuranMode("surah");
        await loadSurahReader(sNum);
        const queue = getActiveSurahAudioQueue(sNum);
        if (!queue.length) return;
        stopQuranAudio();
        quranPlayAllAbort = false;
        if ($("quran-stop-audio-btn")) $("quran-stop-audio-btn").classList.remove("hidden");
        for (const item of queue) {
          if (quranPlayAllAbort) break;
          await playAyahMp3OrTts(item.globalNum, item.ar, item.ref);
        }
        if ($("quran-stop-audio-btn")) $("quran-stop-audio-btn").classList.add("hidden");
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
          const res = await api("/api/attendance/check-in", {
            method: "POST",
            body: { access_code: code },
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
          const res = await api("/api/attendance/check-out", {
            method: "POST",
            body: { access_code: code },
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

  async function init() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    }
    bindEvents();
    applyLanguage();
    await loadBatches();
    if (state.token) {
      try {
        await loadAllData();
        await flushOfflineQueue();
      } catch (e) {
        if (e && e.status === 401) {
          localStorage.removeItem("ft_token");
          localStorage.removeItem("ft_offline_cache");
          state.token = "";
        } else {
          try {
            const cached = JSON.parse(localStorage.getItem("ft_offline_cache") || "null");
            if (cached && cached.user) {
              hydrateStateFromCache(cached);
              updateSyncPill();
            }
          } catch (cacheErr) {}
        }
      }
    }
    setInterval(renderBanner, 30000);
  }

  init();
})();
