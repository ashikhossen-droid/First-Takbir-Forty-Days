(function () {
  "use strict";

  const API_BASE =
    window.location.port === "8000"
      ? ""
      : `${window.location.protocol}//${window.location.hostname}:8000`;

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
    extras: [],
    duas: [],
    hadith: null,
    resources: [],
    notices: [],
    feedback: [],
    qa: [],
    leaderboard: [],
    activeQuiz: null,
    quizAnswers: {},
    prayerDrafts: {},
    deferredInstallPrompt: null,
    offlineQueue: JSON.parse(localStorage.getItem("ft_offline_queue") || "[]"),
  };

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

  function localTodayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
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
    const res = await fetch(`${API_BASE}${path}`, Object.assign({}, options, { headers }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = state.lang === "bn" ? data.error_bn || data.error : data.error;
      throw new Error(msg || "Request failed");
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
      return true;
    } catch (err) {
      if (!navigator.onLine || err.message === "Failed to fetch") {
        state.offlineQueue.push({ path, payload, ts: Date.now() });
        localStorage.setItem("ft_offline_queue", JSON.stringify(state.offlineQueue));
        updateSyncPill();
        showToast(t("queuedOfflineMsg"));
        return false;
      }
      showToast(err.message);
      return false;
    }
  }

  async function flushOfflineQueue() {
    if (!navigator.onLine || !state.token || state.offlineQueue.length === 0) {
      updateSyncPill();
      return;
    }
    const remaining = [];
    for (const item of state.offlineQueue) {
      try {
        await api(item.path, { method: "POST", body: item.payload });
      } catch (e) {
        remaining.push(item);
      }
    }
    state.offlineQueue = remaining;
    localStorage.setItem("ft_offline_queue", JSON.stringify(remaining));
    updateSyncPill();
    if (remaining.length === 0) {
      await loadAllData();
      showToast(t("online"));
    }
  }

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", state.theme);
    $("theme-toggle").textContent = state.theme === "dark" ? t("lightMode") : t("darkMode");
    localStorage.setItem("ft_theme", state.theme);
  }

  function applyLanguage() {
    document.documentElement.lang = state.lang;
    localStorage.setItem("ft_lang", state.lang);
    $("brand-title").textContent = t("brandTitle");
    $("brand-sub").textContent = t("brandSub");
    $("install-app-btn").textContent = t("installApp");
    $("install-modal-title").textContent = t("installHelpTitle");
    $("install-modal-body").textContent = t("installHelpBody");
    $("logout-btn").textContent = t("logout");
    $("admin-link").textContent = t("adminLink");
    $("show-login-btn").textContent = t("loginTab");
    $("show-register-btn").textContent = t("registerTab");
    $("lbl-login-contact").textContent = t("contactLabel");
    $("lbl-login-password").textContent = t("passwordLabel");
    $("btn-login-submit").textContent = t("loginBtn");
    $("demo-student-btn").textContent = t("demoLoginBtn");
    $("fill-otp-btn").textContent = t("fillOtpBtn");
    $("demo-hint").textContent = t("demoHint");
    $("lbl-motive-title").textContent = t("motiveTitle");
    $("lbl-motive-body").textContent = t("motiveBody");
    $("lbl-analytics-title").textContent = t("analyticsTitle");
    $("lbl-sunnah12-title").textContent = t("sunnah12Title");
    $("lbl-quran-reader-title").textContent = t("quranReaderTitle");
    $("lbl-history-title").textContent = t("historyTitle");
    $("lbl-zakat-title").textContent = t("zakatTitle");
    $("lbl-reg-name").textContent = t("nameLabel");
    $("lbl-reg-roll").textContent = t("rollLabel");
    $("lbl-reg-batch").textContent = t("batchLabel");
    $("lbl-reg-contact").textContent = t("contactLabel");
    $("send-otp-btn").textContent = t("sendOtpBtn");
    $("lbl-reg-otp").textContent = t("otpLabel");
    $("lbl-reg-password").textContent = t("passwordLabel");
    $("btn-reg-submit").textContent = t("registerBtn");

    $("tab-btn-takbir").textContent = t("tabTakbir");
    $("tab-btn-checklist").textContent = t("tabChecklist");
    $("tab-btn-library").textContent = t("tabLibrary");
    $("tab-btn-community").textContent = t("tabCommunity");

    $("lbl-hadith-day").textContent = t("hadithDay");
    $("lbl-takbir-progress").textContent = t("takbirProgress");
    $("lbl-streak").textContent = t("currentStreak");
    $("lbl-total-takbir").textContent = t("totalTakbir");
    $("open-40day-report-btn").textContent = t("report40Btn");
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
    $("save-extras-btn").textContent = t("saveBtn");

    $("lbl-duas-section").textContent = t("duasSection");
    $("lbl-pdfs-section").textContent = t("pdfsSection");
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
      <option value="other">${t("fastingOther")}</option>
    `;
    fastingSel.value = curFast;

    applyTheme();
    updateSyncPill();
    if (state.user) {
      renderAll();
    }
  }

  function computeDayOffset(startDateStr) {
    if (!startDateStr) return 1;
    const start = new Date(startDateStr + "T00:00:00");
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diff = Math.floor((today - start) / (1000 * 60 * 60 * 24)) + 1;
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
    $("hadith-text").textContent = state.lang === "bn" ? state.hadith.text_bn : state.hadith.text_en;
    $("hadith-source").textContent = state.lang === "bn" ? state.hadith.source_bn : state.hadith.source_en;
  }

  function getPrayerEntry(dayNum, waqt) {
    return state.prayerLogs.find((r) => r.day_number === dayNum && r.waqt === waqt);
  }

  function renderTakbirTab() {
    const totalTakbir = state.prayerLogs.filter((r) => r.got_first_takbir === 1).length;
    const pct = Math.min(100, Math.round((totalTakbir / 200) * 100));
    $("stat-takbir-pct").textContent = `${pct}% (${totalTakbir}/200)`;
    $("stat-takbir-bar").style.width = `${pct}%`;
    $("stat-streak").textContent = `${state.prayerStats.streak || 0} ${t("daysCompleted")}`;
    $("stat-total-takbir").textContent = `${totalTakbir} / 200`;

    // Milestone badges
    const badges = [
      { days: 7, labelBn: "৭ দিন", labelEn: "7d" },
      { days: 20, labelBn: "২০ দিন", labelEn: "20d" },
      { days: 40, labelBn: "৪০ দিন পূর্ণ", labelEn: "40d Full" },
    ];
    $("milestone-badges").innerHTML = badges
      .map((b) => {
        const earned = (state.prayerStats.streak || 0) >= b.days || totalTakbir >= b.days * 5;
        return `<span class="pill ${earned ? "gold" : ""}">${state.lang === "bn" ? b.labelBn : b.labelEn}</span>`;
      })
      .join("");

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
      state.lang === "bn" ? `দিন ${state.selectedDay40} / ৪০` : `Day ${state.selectedDay40} / 40`;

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
      return `
        <div class="prayer-card ${existing.got_first_takbir ? "takbir-done" : ""} ${isLocked ? "locked" : ""}" data-waqt="${w.key}" data-locked="${isLocked ? "1" : "0"}">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <strong style="font-size:1.05rem;">${state.lang === "bn" ? w.bn : w.en}</strong>
              ${isLocked ? `<span class="pill gold">${t("prayerLockedBadge")}</span>` : `<span class="brand-subtitle">${t("prayerLockHint")}</span>`}
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <label class="brand-subtitle">${t("timeLabel")}</label>
              <input type="time" class="input waqt-time" style="min-height:36px; width:auto;" value="${escapeHtml(existing.prayed_time || "")}" ${isLocked ? "disabled" : ""} />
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
            <input type="text" class="input waqt-desc" style="flex:1; min-width:220px;" placeholder="${escapeHtml(t("notePlaceholder"))}" value="${escapeHtml(existing.description || "")}" ${isLocked ? "disabled" : ""} />
            <button type="button" class="btn btn-primary btn-sm save-waqt-btn" ${isLocked ? "disabled" : ""}>${isLocked ? "Locked" : t("submitLockBtn")}</button>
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
          log_date: localTodayStr(),
          waqt,
          prayed_status: draft.prayed_status,
          got_first_takbir: draft.got_first_takbir,
          prayed_time: draft.prayed_time,
          dua_after: draft.dua_after,
          kalima_tasbih: draft.kalima_tasbih,
          description: draft.description,
        };
        const ok = await saveWithOfflineFallback("/api/prayers/log", payload);
        if (ok || !navigator.onLine) {
          state.prayerLogs.push(payload);
          delete state.prayerDrafts[draftKey];
        }
        await refreshPrayersOnly();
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
    const today = localTodayStr();
    const ex = state.extras.find((e) => e.log_date === today) || {};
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
          log_date: today,
          fasting_type: $("extra-fasting").value || ex.fasting_type || "none",
          quran_pages: Number($("extra-quran").value || ex.quran_pages || 0),
          journal_note: $("extra-journal").value || ex.journal_note || "",
          jumuah_kahf: $("jumuah-kahf").checked ? 1 : 0,
          jumuah_durood: $("jumuah-durood").checked ? 1 : 0,
          jumuah_early: $("jumuah-early").checked ? 1 : 0,
          sadaqah_done: $("extra-sadaqah-done").checked ? 1 : 0,
          sadaqah_note: $("extra-sadaqah-note").value || "",
          sunnah_12: s12,
        };
        await saveWithOfflineFallback("/api/extras/log", payload);
        const idx = state.extras.findIndex((e) => e.log_date === today);
        const updated = Object.assign({}, ex, payload, { sunnah_12_json: JSON.stringify(s12) });
        if (idx >= 0) state.extras[idx] = updated;
        else state.extras.unshift(updated);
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
    const aloneCnt = state.prayerLogs.filter((r) => r.prayed_status === "alone").length;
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
      <p style="font-size:1.15rem; font-weight:600; margin:12px 0;">${escapeHtml(state.user.name)} — ${escapeHtml(state.user.batch_name)} (Roll: ${escapeHtml(state.user.roll)})</p>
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
        return `<td style="color:var(--accent-gold);">${escapeHtml(entry.prayed_status)}</td>`;
      }).join("");
      const notes = window.WAQT_LIST.map((w) => {
        const e = getPrayerEntry(d, w.key);
        return e && e.description ? `${w.en}: ${e.description}` : "";
      })
        .filter(Boolean)
        .join(" | ");
      rows += `<tr><td><strong>${d}</strong></td>${cells}<td style="text-align:left;">${escapeHtml(notes || "—")}</td></tr>`;
    }
    $("matrix-40-wrap").innerHTML = `
      <table class="matrix-table">
        <thead>
          <tr>
            <th>Day</th>
            ${window.WAQT_LIST.map((w) => `<th>${state.lang === "bn" ? w.bn : w.en}</th>`).join("")}
            <th>Notes / কারণ</th>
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

    const todayCompleted = state.checklistLogs.filter(
      (r) => r.month_number === state.selectedMonth && r.day_of_month === state.selectedDay30 && r.completed === 1
    ).length;
    $("checklist-progress-label").textContent = `${t("monthLabel")} ${state.selectedMonth} • ${t("dayOfMonthLabel")} ${state.selectedDay30}: ${todayCompleted} / ${state.checklistItems.length}`;
    const pct = state.checklistItems.length ? Math.round((todayCompleted / state.checklistItems.length) * 100) : 0;
    $("checklist-progress-bar").style.width = `${pct}%`;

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

  async function saveChecklistItem(item, completed, countValue, description) {
    const payload = {
      month_number: state.selectedMonth,
      day_of_month: state.selectedDay30,
      log_date: localTodayStr(),
      item_id: item.id,
      completed: completed ? 1 : 0,
      count_value: countValue,
      description,
    };
    const idx = state.checklistLogs.findIndex(
      (r) =>
        r.month_number === state.selectedMonth &&
        r.day_of_month === state.selectedDay30 &&
        r.item_id === item.id
    );
    if (idx >= 0) state.checklistLogs[idx] = Object.assign({}, state.checklistLogs[idx], payload);
    else state.checklistLogs.push(payload);

    await saveWithOfflineFallback("/api/checklist/log", payload);
    renderChecklistTab();
  }

  function renderChecklistSlide() {
    const stage = $("checklist-slide-view");
    if (!state.checklistItems.length) return;
    const idx = Math.max(0, Math.min(state.currentSlideIdx, state.checklistItems.length - 1));
    state.currentSlideIdx = idx;
    const item = state.checklistItems[idx];
    const entry = getChecklistEntry(item.id) || { completed: 0, count_value: 0, description: "" };
    const title = state.lang === "bn" ? item.title_bn : item.title_en;

    const tasbihHtml =
      item.target_count > 1
        ? `
        <div class="tasbih-widget">
          <span class="tasbih-count" id="slide-tasbih-val">${entry.count_value || 0} / ${item.target_count}</span>
          <button type="button" class="btn btn-primary btn-sm" id="slide-tasbih-tap">${t("tasbihTap")}</button>
          <button type="button" class="btn btn-sm" id="slide-tasbih-ten">${t("tasbihTen")}</button>
          <button type="button" class="btn btn-sm" id="slide-tasbih-reset">${t("tasbihReset")}</button>
        </div>`
        : "";

    const cat = getCategoryMeta(item.category);
    const hasSaved = state.checklistLogs.some(
      (r) => r.month_number === state.selectedMonth && r.day_of_month === state.selectedDay30 && r.item_id === item.id
    );
    const isYes = entry.completed === 1;
    const isNo = hasSaved && entry.completed === 0;
    stage.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding-bottom:10px; border-bottom:1px solid var(--border-hairline);">
        <span class="pill gold">${idx + 1} / ${state.checklistItems.length}</span>
        <span class="pill ${isYes ? "success" : isNo ? "danger" : ""}" style="gap:6px;">
          ${cat.svg}
          <span>${isYes ? t("markedDone") : isNo ? t("markedNotDone") : (state.lang === "bn" ? cat.bn : cat.en)}</span>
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
        <label>${t("notePlaceholder")}</label>
        <textarea class="textarea" id="slide-desc" placeholder="${escapeHtml(t("notePlaceholder"))}">${escapeHtml(entry.description || "")}</textarea>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn" id="slide-prev-btn" ${idx === 0 ? "disabled" : ""}>${t("prevSlide")}</button>
          <button type="button" class="btn" id="slide-next-btn" ${idx === state.checklistItems.length - 1 ? "disabled" : ""}>${t("nextSlide")}</button>
        </div>
        <button type="button" class="btn btn-primary" id="slide-save-note-btn">${t("saveBtn")}</button>
      </div>
    `;

    let pendingDone = entry.completed ? 1 : 0;
    $("slide-yes-btn").addEventListener("click", () => {
      pendingDone = 1;
      $("slide-yes-btn").classList.add("active-yes");
      $("slide-no-btn").classList.remove("active-no");
    });
    $("slide-no-btn").addEventListener("click", () => {
      pendingDone = 0;
      $("slide-no-btn").classList.add("active-no");
      $("slide-yes-btn").classList.remove("active-yes");
      $("slide-desc").focus();
    });
    $("slide-prev-btn").addEventListener("click", () => {
      if (state.currentSlideIdx > 0) {
        state.currentSlideIdx--;
        renderChecklistSlide();
      }
    });
    $("slide-next-btn").addEventListener("click", () => {
      if (state.currentSlideIdx < state.checklistItems.length - 1) {
        state.currentSlideIdx++;
        renderChecklistSlide();
      }
    });
    $("slide-save-note-btn").addEventListener("click", async () => {
      const cnt = entry.count_value || (pendingDone ? item.target_count : 0);
      await saveChecklistItem(item, pendingDone, cnt, $("slide-desc").value);
      if (state.currentSlideIdx < state.checklistItems.length - 1) {
        state.currentSlideIdx++;
        renderChecklistSlide();
      }
    });

    if (item.target_count > 1) {
      const updateTasbih = (delta, reset = false) => {
        const nextVal = reset ? 0 : (entry.count_value || 0) + delta;
        const autoDone = nextVal >= item.target_count ? 1 : pendingDone;
        saveChecklistItem(item, autoDone, nextVal, $("slide-desc").value);
      };
      $("slide-tasbih-tap").addEventListener("click", () => updateTasbih(1));
      $("slide-tasbih-ten").addEventListener("click", () => updateTasbih(10));
      $("slide-tasbih-reset").addEventListener("click", () => updateTasbih(0, true));
    }
  }

  function renderChecklistGrid() {
    const grid = $("checklist-grid-view");
    grid.innerHTML = state.checklistItems
      .map((item) => {
        const entry = getChecklistEntry(item.id) || { completed: 0, count_value: 0, description: "" };
        const hasSaved = state.checklistLogs.some(
          (r) => r.month_number === state.selectedMonth && r.day_of_month === state.selectedDay30 && r.item_id === item.id
        );
        const isYes = entry.completed === 1;
        const isNo = hasSaved && entry.completed === 0;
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
                <span class="pill ${isYes ? "success" : isNo ? "danger" : ""}">${isYes ? t("markedDone") : isNo ? t("markedNotDone") : (state.lang === "bn" ? cat.bn : cat.en)}</span>
              </div>
              <div style="font-weight:500;">${escapeHtml(title)}</div>
              <div class="yesno-group">
                <button type="button" class="yesno-btn ${isYes ? "active-yes" : ""} grid-yes-btn">✓ ${t("yesLabel")}</button>
                <button type="button" class="yesno-btn ${isNo ? "active-no" : ""} grid-no-btn">✕ ${t("noLabel")}</button>
              </div>
              ${
                item.target_count > 1
                  ? `<div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                       <span class="pill gold">${entry.count_value || 0}/${item.target_count}</span>
                       <button type="button" class="btn btn-sm grid-tasbih-ten">+10</button>
                     </div>`
                  : ""
              }
            </div>
            <div style="display:flex; gap:6px;">
              <input type="text" class="input grid-desc" style="min-height:38px; font-size:0.82rem;" placeholder="${escapeHtml(t("notePlaceholder"))}" value="${escapeHtml(entry.description || "")}" />
              <button type="button" class="btn btn-sm btn-primary grid-save-btn">${t("saveBtn")}</button>
            </div>
          </article>
        `;
      })
      .join("");

    grid.querySelectorAll(".square-box").forEach((box) => {
      const id = Number(box.dataset.itemId);
      const item = state.checklistItems.find((i) => i.id === id);
      const entry = getChecklistEntry(id) || { completed: 0, count_value: 0, description: "" };
      let pendingDone = entry.completed ? 1 : 0;
      const yesBtn = box.querySelector(".grid-yes-btn");
      const noBtn = box.querySelector(".grid-no-btn");
      yesBtn.addEventListener("click", () => {
        pendingDone = 1;
        yesBtn.classList.add("active-yes");
        noBtn.classList.remove("active-no");
      });
      noBtn.addEventListener("click", () => {
        pendingDone = 0;
        noBtn.classList.add("active-no");
        yesBtn.classList.remove("active-yes");
        box.querySelector(".grid-desc").focus();
      });
      box.querySelector(".grid-save-btn").addEventListener("click", () => {
        const cnt = entry.count_value || (pendingDone ? item.target_count : 0);
        saveChecklistItem(item, pendingDone, cnt, box.querySelector(".grid-desc").value);
      });
      const tenBtn = box.querySelector(".grid-tasbih-ten");
      if (tenBtn) {
        tenBtn.addEventListener("click", () => {
          const nextVal = (entry.count_value || 0) + 10;
          saveChecklistItem(item, nextVal >= item.target_count ? 1 : pendingDone, nextVal, box.querySelector(".grid-desc").value);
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
        ? "var(--accent-primary); color:#fff;"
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
    const today = localTodayStr();
    const ex = state.extras.find((e) => e.log_date === today) || {};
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

  function speakDua(text) {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "ar-SA";
      utter.rate = 0.85;
      window.speechSynthesis.speak(utter);
    }
    // Gentle audio confirmation tone via Web Audio API
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = 528;
      gain.gain.setValueAtTime(0.05, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    } catch (e) {}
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
      ],
    },
    114: {
      ayahs: [
        { ar: "قُلْ أَعُوْذُ بِرَبِّ النَّاسِ", tr_bn: "কুল আঊযু বিরাব্বিন নাস", bn: "বলুন, আমি আশ্রয় গ্রহণ করছি মানুষের পালনকর্তার নিকট।", en: "Say, I seek refuge in the Lord of mankind." },
        { ar: "مَلِكِ النَّاسِ • إِلٰهِ النَّاسِ", tr_bn: "মালিকিন নাস, ইলাহিন নাস", bn: "মানুষের অধিপতি, মানুষের ইলাহের নিকট।", en: "The Sovereign of mankind, the God of mankind." },
      ],
    },
  };

  function latinToBanglaPronunciation(txt) {
    if (!txt) return "";
    return txt
      .replace(/th/gi, "ছ")
      .replace(/dh/gi, "য")
      .replace(/sh/gi, "শ")
      .replace(/kh/gi, "খ")
      .replace(/gh/gi, "গ")
      .replace(/aa/gi, "আ")
      .replace(/ee|ii/gi, "ঈ")
      .replace(/oo|uu/gi, "ঊ")
      .replace(/['`’‘]/g, "")
      .replace(/b/gi, "ব")
      .replace(/c/gi, "ক")
      .replace(/d/gi, "দ")
      .replace(/f/gi, "ফ")
      .replace(/g/gi, "গ")
      .replace(/h/gi, "হ")
      .replace(/j/gi, "জ")
      .replace(/k/gi, "ক")
      .replace(/l/gi, "ল")
      .replace(/m/gi, "ম")
      .replace(/n/gi, "ন")
      .replace(/p/gi, "প")
      .replace(/q/gi, "ক্ব")
      .replace(/r/gi, "র")
      .replace(/s/gi, "স")
      .replace(/t/gi, "ত")
      .replace(/w/gi, "ও")
      .replace(/y/gi, "ই")
      .replace(/z/gi, "য")
      .replace(/a/gi, "া")
      .replace(/i/gi, "ি")
      .replace(/u/gi, "ু")
      .replace(/e/gi, "ে")
      .replace(/o/gi, "ো");
  }

  async function loadSurahReader(num) {
    const box = $("quran-ayahs-box");
    const offline = OFFLINE_SURAHS[num];
    if (offline) {
      box.innerHTML = offline.ayahs
        .map(
          (a, i) => `<div class="card card-sm stack-sm">
            <div style="display:flex; justify-content:space-between;"><span class="pill gold">${num}:${i + 1}</span></div>
            <p class="arabic-text" style="margin:0;">${escapeHtml(a.ar)}</p>
            <p style="margin:0; font-weight:500; color:var(--accent-primary);">উচ্চারণ: ${escapeHtml(a.tr_bn)}</p>
            <p style="margin:0; color:var(--text-secondary);">অর্থ: ${escapeHtml(state.lang === "bn" ? a.bn : a.en)}</p>
          </div>`
        )
        .join("");
    } else {
      box.innerHTML = `<div class="pill">${state.lang === "bn" ? "সূরা লোড হচ্ছে..." : "Loading Surah..."}</div>`;
    }
    if (navigator.onLine) {
      try {
        const res = await fetch(`https://api.alquran.cloud/v1/surah/${num}/editions/quran-uthmani,en.transliteration,bn.bengali,en.sahih`);
        const json = await res.json();
        if (json.code === 200 && json.data && json.data.length === 4) {
          const [arEd, trEd, bnEd, enEd] = json.data;
          box.innerHTML = arEd.ayahs
            .map((a, i) => {
              const rawTr = trEd.ayahs[i]?.text || "";
              const trLine = offline && offline.ayahs[i]?.tr_bn
                ? offline.ayahs[i].tr_bn
                : `${latinToBanglaPronunciation(rawTr)} (${rawTr})`;
              return `<div class="card card-sm stack-sm">
                <span class="pill gold">${num}:${a.numberInSurah}</span>
                <p class="arabic-text" style="margin:0;">${escapeHtml(a.text)}</p>
                <p style="margin:0; font-weight:500; color:var(--accent-primary);">${state.lang === "bn" ? "উচ্চারণ:" : "Pronunciation:"} ${escapeHtml(trLine)}</p>
                <p style="margin:0; color:var(--text-secondary);">${state.lang === "bn" ? "অর্থ:" : "Meaning:"} ${escapeHtml(state.lang === "bn" ? (bnEd.ayahs[i]?.text || "") : (enEd.ayahs[i]?.text || ""))}</p>
              </div>`;
            })
            .join("");
        }
      } catch (e) {}
    }
  }

  function renderHistoryAndZakat() {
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
          ? `নিট সম্পদ: ${net.toLocaleString()} • প্রদেয় যাকাত (২.৫%): ${due.toLocaleString()}`
          : `Net Wealth: ${net.toLocaleString()} • Zakat Due (2.5%): ${due.toLocaleString()}`;
    };
    document.querySelectorAll(".zakat-in").forEach((inp) => (inp.oninput = calcZakat));
    calcZakat();
  }

  function renderLibraryTab() {
    // All 114 Surahs selector
    const sel = $("quran-surah-select");
    if (!sel.options.length) {
      const list = window.QURAN_114_SURAHS || [[1, "আল-ফাতিহা", "Al-Fatihah", 7]];
      sel.innerHTML = list
        .map((s) => `<option value="${s[0]}">${s[0]}. ${state.lang === "bn" ? s[1] : s[2]} (${s[3]})</option>`)
        .join("");
      sel.addEventListener("change", () => loadSurahReader(Number(sel.value)));
    }
    loadSurahReader(Number(sel.value || 1));
    renderHistoryAndZakat();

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

    // Resources (PDFs + Hadith + Quiz)
    $("resources-list").innerHTML = state.resources
      .map((r) => {
        const pdfLink = r.file_name
          ? `<a class="btn btn-sm" href="${API_BASE}/api/resources/${r.id}/download?token=${encodeURIComponent(state.token)}" target="_blank" rel="noopener">${t("downloadPdf")}</a>`
          : "";
        const quizBtn = r.quiz_id
          ? `<button type="button" class="btn btn-sm btn-primary start-quiz-btn" data-quiz-id="${r.quiz_id}">${t("startQuiz")} (${r.question_count})</button>`
          : "";
        return `
          <article class="card card-sm stack-sm">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
              <strong>${escapeHtml(state.lang === "bn" ? r.title_bn : r.title_en)}</strong>
              <span class="pill">${escapeHtml(r.resource_type.toUpperCase())}</span>
            </div>
            ${r.content_text ? `<p style="margin:0; white-space:pre-line; color:var(--text-secondary);">${escapeHtml(r.content_text)}</p>` : ""}
            <div style="display:flex; gap:8px; flex-wrap:wrap;">${pdfLink}${quizBtn}</div>
          </article>
        `;
      })
      .join("");

    $("resources-list").querySelectorAll(".start-quiz-btn").forEach((btn) => {
      btn.addEventListener("click", () => startQuiz(Number(btn.dataset.quizId)));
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
          <button type="button" class="btn btn-sm" id="close-quiz-btn">✕</button>
        </div>
        <div class="pill success" style="font-size:1.1rem; padding:10px 16px;">
          Score: ${result.score} / ${result.total_questions} (${result.percentage}%)
        </div>
        <div class="stack-sm">
          ${result.review
            .map(
              (r, i) => `
            <div class="card card-sm stack-sm" style="border-color:${r.is_correct ? "var(--accent-primary)" : "var(--status-danger)"};">
              <strong>${i + 1}. ${escapeHtml(state.lang === "bn" ? r.question_bn : r.question_en)}</strong>
              <div>${r.is_correct ? "✓ Correct" : "✕ Incorrect — Correct: " + escapeHtml(r.options[r.correct_index] || "")}</div>
              ${r.explanation_bn ? `<small style="color:var(--text-muted);">${escapeHtml(state.lang === "bn" ? r.explanation_bn : r.explanation_en)}</small>` : ""}
            </div>`
            )
            .join("")}
        </div>
      `;
      $("close-quiz-btn").addEventListener("click", () => card.classList.add("hidden"));
      return;
    }

    const prevBest = attempts && attempts.length ? `Last: ${attempts[0].score}/${attempts[0].total_questions}` : "";
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <h3 style="margin:0;">${escapeHtml(state.lang === "bn" ? quiz.title_bn : quiz.title_en)} (${questions.length})</h3>
        <div style="display:flex; gap:8px; align-items:center;">
          ${prevBest ? `<span class="pill gold">${prevBest}</span>` : ""}
          <button type="button" class="btn btn-sm" id="close-quiz-btn">✕</button>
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
      <div class="card card-sm" style="display:flex; justify-content:space-between; align-items:center;">
        <div><strong>#${idx + 1} ${escapeHtml(u.name)}</strong> <span class="brand-subtitle">(Roll: ${escapeHtml(u.roll)})</span></div>
        <span class="pill success">${u.takbir_count} Takbir • ${u.checklist_count} Deeds</span>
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
                : `<span class="pill gold">Answered</span>`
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

  function renderAll() {
    renderBanner();
    renderHadith();
    renderTakbirTab();
    renderChecklistTab();
    renderLibraryTab();
    renderCommunityTab();
  }

  async function refreshPrayersOnly() {
    try {
      const p = await api("/api/prayers");
      state.prayerLogs = p.logs || [];
      state.prayerStats = p.stats || state.prayerStats;
      renderTakbirTab();
    } catch (e) {}
  }

  async function loadAllData() {
    const [meRes, prayersRes, itemsRes, clRes, exRes, duasRes, hadithRes, resRes, noticesRes, fbRes, qaRes, lbRes] =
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
      ]);
    state.user = meRes.user;
    state.prayerLogs = prayersRes.logs || [];
    state.prayerStats = prayersRes.stats || { streak: 0, total_takbir: 0 };
    state.checklistItems = itemsRes.items || [];
    state.checklistLogs = clRes.logs || [];
    state.extras = exRes.extras || [];
    state.duas = duasRes.duas || [];
    state.hadith = hadithRes.hadith;
    state.resources = resRes.resources || [];
    state.notices = noticesRes.notices || [];
    state.feedback = fbRes.feedback || [];
    state.qa = qaRes.questions || [];
    state.leaderboard = lbRes.leaderboard || [];

    const offset = computeDayOffset(state.user.start_date);
    state.selectedDay40 = Math.min(40, offset);
    state.selectedMonth = Math.min(4, Math.floor((offset - 1) / 30) + 1);
    state.selectedDay30 = ((offset - 1) % 30) + 1;

    $("auth-view").classList.add("hidden");
    $("app-view").classList.remove("hidden");
    $("mobile-nav").classList.remove("hidden");
    $("logout-btn").classList.remove("hidden");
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
    ["takbir", "checklist", "library", "community"].forEach((name) => {
      $(`panel-${name}`).classList.toggle("hidden", name !== tabName);
      document.querySelectorAll(`[data-tab="${name}"]`).forEach((b) => b.classList.toggle("active", name === tabName));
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
    $("show-login-btn").addEventListener("click", () => {
      $("show-login-btn").classList.add("active");
      $("show-register-btn").classList.remove("active");
      $("login-form").classList.remove("hidden");
      $("register-form").classList.add("hidden");
    });
    $("show-register-btn").addEventListener("click", () => {
      $("show-register-btn").classList.add("active");
      $("show-login-btn").classList.remove("active");
      $("register-form").classList.remove("hidden");
      $("login-form").classList.add("hidden");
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
        state.token = res.token;
        localStorage.setItem("ft_token", state.token);
        await loadAllData();
      } catch (err) {
        $("reg-error").textContent = err.message;
        $("reg-error").classList.remove("hidden");
      }
    });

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

    $("logout-btn").addEventListener("click", async () => {
      try {
        await api("/api/auth/logout", { method: "POST" });
      } catch (e) {}
      state.token = "";
      state.user = null;
      localStorage.removeItem("ft_token");
      $("auth-view").classList.remove("hidden");
      $("app-view").classList.add("hidden");
      $("mobile-nav").classList.add("hidden");
      $("logout-btn").classList.add("hidden");
    });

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
        const desc = `"${String(r.description || "").replace(/"/g, '""')}"`;
        lines.push(`${r.day_number},${r.waqt},${r.prayed_status},${r.got_first_takbir},${r.prayed_time},${r.dua_after},${r.kalima_tasbih},${desc}`);
      });
      const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "my-40-day-takbir.csv";
      a.click();
    });

    $("calc-sunset").addEventListener("change", updateTahajjudCalc);
    $("calc-fajr").addEventListener("change", updateTahajjudCalc);

    const saveExtras = async () => {
      const today = localTodayStr();
      const existing = state.extras.find((e) => e.log_date === today) || {};
      let s12 = {};
      try {
        s12 = typeof existing.sunnah_12_json === "string" ? JSON.parse(existing.sunnah_12_json || "{}") : (existing.sunnah_12 || {});
      } catch (e) {}
      const payload = {
        log_date: today,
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
      await saveWithOfflineFallback("/api/extras/log", payload);
      const idx = state.extras.findIndex((e) => e.log_date === payload.log_date);
      const merged = Object.assign({}, existing, payload, { sunnah_12_json: JSON.stringify(s12) });
      if (idx >= 0) state.extras[idx] = merged;
      else state.extras.unshift(merged);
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
        localStorage.removeItem("ft_token");
        state.token = "";
      }
    }
    setInterval(renderBanner, 30000);
  }

  init();
})();
