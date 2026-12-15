/* Расписание — PWA + Pyodide */
(function () {
  "use strict";

  // ---------- Состояние ----------
  const state = {
    pyodide: null,
    parserReady: false,
    data: { days: {}, groups: [], files: [], updatedAt: null },
    selectedGroup: null,
    selectedDate: null,  // ISO-дата
  };

  // ---------- DOM ----------
  const $ = (sel) => document.querySelector(sel);
  const calendarBar = $("#calendarBar");
  const weekLabel = $("#weekLabel");
  const prevWeekBtn = $("#prevWeekBtn");
  const nextWeekBtn = $("#nextWeekBtn");
  const todayBtn = $("#todayBtn");
  const datePickBtn = $("#datePickBtn");
  const dateInput = $("#dateInput");
  const groupBar = $("#groupBar");
  const dayView = $("#dayView");
  const emptyState = $("#emptyState");
  const bootOverlay = $("#bootOverlay");
  const bootText = $("#bootText");
  const fileInput = $("#fileInput");
  const settingsOverlay = $("#settingsOverlay");
  const themeSwitch = $("#themeSwitch");
  const colorGrid = $("#colorGrid");
  const toastEl = $("#toast");

  // ---------- IndexedDB ----------
  const DB_NAME = "schedule-db";
  const DB_VERSION = 1;
  const STORE = "kv";

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function dbGet(key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function dbPut(key, value) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function dbClear() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // ---------- Patterns ----------
  const DAY_NAMES = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
  const DAY_NAMES_FULL = ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];
  const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня",
                  "июля", "августа", "сентября", "октября", "ноября", "декабря"];

  function isoOf(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  const scheduleClock = new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });

  function scheduleNow(now = new Date()) {
    const parts = Object.fromEntries(scheduleClock.formatToParts(now).map(p => [p.type, p.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
  }

  function todayISO() { return scheduleNow().date; }
  function parseISO(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  function addDays(base, n) {
    const d = new Date(base); d.setDate(d.getDate() + n); return d;
  }

  // ---------- Pyodide boot ----------
  function withTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error("Зависло на этапе: " + label + " (> " + ms + " мс)")), ms)
      ),
    ]);
  }

  async function boot() {
    try {
      if (!window.loadPyodide) throw new Error("loadPyodide недоступен (нет сети?)");

      const pyodide = await withTimeout(
        loadPyodide({ indexURL: "https://cdn.jsdelivr.net/pyodide/v314.0.6/full/" }),
        120000,
        "загрузка Python-движка"
      ).catch((e) => {
        throw new Error("Ошибка загрузки Python: " + (e && e.message));
      });

      const resp = await fetch("parser.py", { cache: "no-store" });
      if (!resp.ok) throw new Error("Не удалось скачать parser.py (" + resp.status + ")");
      const src = await resp.text();

      try {
        pyodide.runPython(src);
      } catch (e) {
        throw new Error("Ошибка компиляции парсера:\n" + (e && e.message ? e.message : String(e)));
      }

      const check = pyodide.runPython('"parse_to_json" in globals()');
      if (!check) throw new Error("Парсер не скомпилировался");

      state.pyodide = pyodide;
      state.parserReady = true;
      hideBoot();
      console.log("Pyodide готов");
      setBusy(false);
      initDisk();
    } catch (e) {
      console.error(e);
      if (Object.keys(state.data.days).length) {
        const message = "Открыта сохранённая версия. Для обновления перезагрузите страницу при наличии сети";
        diskStatus(message);
        toast(message);
        return;
      }
      renderBootError(e && e.message ? e.message : String(e));
    }
  }

  function renderBootError(msg) {
    bootOverlay.innerHTML =
      '<div class="boot-card">' +
      '<p class="boot-err"></p>' +
      '<button id="retryBootBtn" class="btn btn-primary">Повторить</button>' +
      '<button id="hardReloadBtn" class="btn btn-ghost">Полный сброс кэша</button>' +
      "</div>";
    bootOverlay.querySelector(".boot-err").textContent = "Не удалось запустить парсер:\n" + msg;
    bootOverlay.hidden = false;
    bootOverlay.querySelector("#retryBootBtn").addEventListener("click", () => location.reload());
    bootOverlay.querySelector("#hardReloadBtn").addEventListener("click", hardReset);
  }

  // Полный сброс: удаляем SW-кэши и регистрацию, чтобы избавиться от устаревших копий.
  async function hardReset() {
    const names = (await caches.keys()) || [];
    await Promise.all(names.map((n) => caches.delete(n)));
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all((regs || []).map((r) => r.unregister()));
    }
    location.reload();
  }


  function showBoot(t) {
    bootText.textContent = t;
    bootOverlay.hidden = false;
  }
  function hideBoot() { bootOverlay.hidden = true; }

  // ---------- Парсинг файла ----------
  async function parseFile(buffer) {
    const py = state.pyodide;
    // передаём байты в Python
    py.globals.set("__schedule_bytes__", new Uint8Array(buffer));
    py.runPython("__schedule_result__ = parse_to_json(bytes(__schedule_bytes__))");
    const jsonStr = py.globals.get("__schedule_result__");
    return JSON.parse(jsonStr);
  }

  // ---------- Слияние ----------
  function mergeFile(newParsed, filename) {
    const newDays = newParsed.days || {};
    const mergedDays = JSON.parse(JSON.stringify(state.data.days || {}));

    // Новые даты (перезаписывают пересечения), включая пустые дни
    for (const iso of Object.keys(newDays)) {
      mergedDays[iso] = newDays[iso] || {};
    }

    // Объединение групп: сохраняем все найденные группы
    const groups = Array.from(new Set([...(state.data.groups || []), ...(newParsed.groups || [])]));

    const disk = state.data.disk;
    state.data = {
      days: mergedDays,
      groups,
      // При возврате к Диску заново сверяем данные после локального импорта.
      disk: disk && { ...disk, hash: null, dates: disk.dates.filter(iso => !(iso in newDays)) },
      files: [...(state.data.files || []), filename],
      updatedAt: new Date().toISOString(),
    };
    return state.data;
  }

  // ---------- Рендер календаря (неделя) ----------
  function startOfWeek(d) {
    // неделя Пн..Вс
    const dow = (d.getDay() + 6) % 7;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow);
  }

  function renderCalendar() {
    const today = todayISO();
    todayBtn.setAttribute("aria-pressed", state.selectedDate === today);
    const selected = parseISO(state.selectedDate);
    const start = startOfWeek(selected);
    const month = selected.toLocaleDateString("ru-RU", { month: "long" });
    weekLabel.textContent = month[0].toUpperCase() + month.slice(1) + " " + selected.getFullYear();
    calendarBar.replaceChildren();
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      const iso = isoOf(d);
      const count = state.data.days[iso]?.[state.selectedGroup]?.length || 0;
      const chip = document.createElement("button");
      chip.className = "day-chip";
      chip.setAttribute("aria-pressed", iso === state.selectedDate);
      if (iso === today) chip.setAttribute("aria-current", "date");
      if (count) chip.classList.add("has-lessons");
      chip.setAttribute("aria-label", dateLabel(d) + ", " + countLabel(count));
      chip.innerHTML = `<span>${DAY_NAMES[d.getDay()]}</span><strong>${d.getDate()}</strong><i></i>`;
      chip.addEventListener("click", () => selectDate(iso));
      calendarBar.appendChild(chip);
    }
  }

  function selectDate(iso) {
    state.selectedDate = iso;
    renderCalendar();
    renderDay();
    savePrefs();
  }

  function shiftWeek(direction) {
    selectDate(isoOf(addDays(parseISO(state.selectedDate), direction * 7)));
  }

  function setupWeekSwipe() {
    let start = null;
    calendarBar.addEventListener("touchstart", event => {
      start = event.touches.length === 1 ? event.touches[0] : null;
    }, { passive: true });
    calendarBar.addEventListener("touchcancel", () => { start = null; });
    calendarBar.addEventListener("touchend", event => {
      if (!start) return;
      const end = event.changedTouches[0];
      const dx = end.clientX - start.clientX;
      const dy = end.clientY - start.clientY;
      start = null;
      if (Math.abs(dx) < 44 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      // После свайпа не выбираем дату под пальцем вторым событием click.
      if (event.cancelable) event.preventDefault();
      shiftWeek(dx < 0 ? 1 : -1);
    }, { passive: false });
  }

  function dateLabel(d) {
    return `${DAY_NAMES_FULL[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
  }

  function countLabel(n) {
    const form = n % 100 >= 11 && n % 100 <= 14 ? "пар" :
      n % 10 === 1 ? "пара" : [2, 3, 4].includes(n % 10) ? "пары" : "пар";
    return n + " " + form;
  }

  function renderDay() {
    const iso = state.selectedDate;
    const day = state.data.days[iso];
    const lessons = day?.[state.selectedGroup] || [];
    const hasData = Object.keys(state.data.days).length > 0;
    emptyState.hidden = hasData;
    $(".day-heading").hidden = !hasData;
    dayView.replaceChildren();
    if (!hasData) return;

    $("#dayTitle").textContent = dateLabel(parseISO(iso));
    $("#lessonCount").hidden = !lessons.length;
    $("#lessonCount").textContent = countLabel(lessons.length);
    if (!lessons.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = day ? "В этот день пар нет" : "На эту дату нет данных в файле";
      dayView.appendChild(empty);
      return;
    }

    const sorted = lessons.slice().sort((a, b) => a.num - b.num);
    sorted.forEach(lesson => dayView.appendChild(lessonCard(lesson)));
    updateCurrentLesson();
  }

  function updateCurrentLesson(now = scheduleNow()) {
    // Парсер нормализует обе границы до ЧЧ:ММ. Конец пары уже относится к перемене.
    for (const card of dayView.querySelectorAll(".lesson-card")) {
      const { start, end } = card.dataset;
      const current = now.date === state.selectedDate && start <= now.time && now.time < end;
      if (current) card.setAttribute("aria-current", "time");
      else card.removeAttribute("aria-current");
    }
  }

  function startLessonClock() {
    let date = todayISO();
    let timer;
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      const now = scheduleNow();
      if (date !== now.date) {
        date = now.date;
        renderCalendar();
      }
      updateCurrentLesson(now);
      timer = setTimeout(tick, 60000 - Date.now() % 60000);
    }
    document.addEventListener("visibilitychange", tick);
    tick();
  }

  // Разделяем только знакомые окончания. Свободный текст остаётся целиком.
  function lessonDetails(text) {
    const room = text.match(/\s+(\d{1,2}-\s*\d{1,4}[а-я]?)$/iu);
    const body = room ? text.slice(0, room.index) : text;
    const teacher = body.match(/\s+([А-ЯЁ][а-яё-]+\s+[А-ЯЁ]\.\s*[А-ЯЁ]\.)$/u);
    const subject = teacher ? body.slice(0, teacher.index) : body;
    const type = subject.match(/\s+\((ПЗ|ЛК)\)$/);
    return {
      name: (type ? subject.slice(0, type.index) : subject).replace(/\s*\/\s*/g, " / "),
      room: room?.[1].replace(/\s/g, ""),
      teacher: teacher?.[1],
      type: type && (type[1] === "ПЗ" ? "Практика" : "Лекция"),
    };
  }

  function lessonCard(lesson) {
    const { name, room, teacher, type } = lessonDetails(lesson.text);
    const icon = /атлетик|футбол|физкультур/i.test(name) ? "sport" :
      /язык|лингвистик/i.test(name) ? "language" : "book";
    const card = document.createElement("article");
    card.className = "lesson-card " + icon;
    card.innerHTML = `
      <div class="time"><strong></strong><span></span></div>
      <div class="timeline"></div>
      <div class="lesson">
        <div class="subject-icon"><svg><use href="#${icon}"/></svg></div>
        <div class="lesson-info">
          <h3 class="lesson-text"></h3>
          <div class="details"></div>
        </div>
        <div class="lesson-status">
          <span class="number"></span>
          <span class="live-label">Идёт сейчас</span>
        </div>
      </div>`;
    const [start, end] = (lesson.time || "").split(/\s*[-–]\s*/);
    if (start && end) {
      card.dataset.start = start;
      card.dataset.end = end;
    }
    card.querySelector(".time strong").textContent = start;
    card.querySelector(".time span").textContent = end || "";
    card.querySelector(".number").textContent = lesson.num + " пара";
    card.querySelector("h3").textContent = name;
    for (const [symbol, value] of [["person", teacher], ["pin", room], ["", type]]) {
      if (!value) continue;
      const detail = document.createElement("span");
      if (symbol) detail.innerHTML = `<svg><use href="#${symbol}"/></svg>`;
      detail.append(value);
      card.querySelector(".details").append(detail);
    }
    return card;
  }

  function renderGroupBar() {
    const groups = state.data.groups;
    groupBar.replaceChildren();
    groupBar.hidden = !groups.length;
    if (!groups.includes(state.selectedGroup)) state.selectedGroup = groups[0] || null;
    for (const group of groups) {
      const chip = document.createElement("button");
      chip.textContent = group.replace(/^(\d+) языковая группа$/i, "$1 группа");
      chip.title = group;
      chip.setAttribute("aria-pressed", group === state.selectedGroup);
      chip.addEventListener("click", () => {
        state.selectedGroup = group;
        renderAll();
        savePrefs();
      });
      groupBar.appendChild(chip);
    }
  }

  function savePrefs() {
    dbPut("prefs", { group: state.selectedGroup, date: state.selectedDate }).catch(() => {});
  }

  function renderAll() {
    renderGroupBar();
    renderCalendar();
    renderDay();
  }

  function openDatePicker() {
    dateInput.value = state.selectedDate;
    if (dateInput.showPicker) dateInput.showPicker();
    else { dateInput.focus(); dateInput.click(); }
  }

  const palettes = {
    iris: "Ирис",
    matcha: "Матча",
    plum: "Умэ",
    tide: "Прилив",
    amber: "Янтарь",
    blue: "Индиго",
  };

  function applyTheme() {
    const root = document.documentElement;
    themeSwitch.checked = localStorage.getItem("rc-theme") === "dark";
    root.dataset.theme = themeSwitch.checked ? "dark" : "light";
    const palette = localStorage.getItem("rc-palette");
    root.dataset.palette = Object.hasOwn(palettes, palette) ? palette : "iris";
    for (const swatch of colorGrid.children) {
      swatch.setAttribute("aria-pressed", swatch.dataset.palette === root.dataset.palette);
    }
    $('meta[name="theme-color"]').content = getComputedStyle(document.body).backgroundColor;
  }

  function setupColorGrid() {
    for (const [id, name] of Object.entries(palettes)) {
      const swatch = document.createElement("button");
      swatch.dataset.palette = id;
      swatch.innerHTML = "<i></i>";
      swatch.append(name);
      swatch.addEventListener("click", () => {
        localStorage.setItem("rc-palette", id);
        applyTheme();
      });
      colorGrid.appendChild(swatch);
    }
  }

  function openSettings() {
    settingsOverlay.showModal();
  }

  let toastTimer = null;
  function toast(msg) {
    if (document.hidden) {
      document.addEventListener("visibilitychange", () => toast(msg), { once: true });
      return;
    }
    (settingsOverlay.open ? $("#dialogToast") : document.body).append(toastEl);
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 5200);
  }

  // Ключ и путь из параметра url просмотрщика docs.yandex.ru.
  const diskQuery = new URLSearchParams({
    public_key: "LXa8eBokh2qnso+cD6TjxOuVRHJFA25/0ZsNDDWaP2qtfT9i6QCfQ/On0qYHxczVq/J6bpmRyOJonT3VoXnDag==",
    path: "/45.03.02 Лингвистика Цифровая   лингвистика (английский язык + китайский или корейский языки)/3 курс.xlsx",
  });
  const autoRefresh = $("#autoRefresh");
  const hour = 60 * 60 * 1000;
  let busy = false;
  let nextCheck = 0;

  function setBusy(value) {
    busy = value;
    document.querySelectorAll(".disk-refresh, #loadFileBtn2, #emptyUploadBtn, #clearAllBtn2")
      .forEach(button => { button.disabled = value; });
  }

  function diskStatus(message = "") {
    const last = state.data.disk?.checkedAt;
    const when = last ? "Проверено " + new Date(last).toLocaleString("ru-RU", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
    }) : "3 курс.xlsx";
    document.querySelectorAll(".disk-status").forEach(el => {
      el.textContent = [message, when].filter(Boolean).join(" · ");
    });
  }

  async function diskRequest(url, format) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(url, {
        cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return await response[format]();
    } finally {
      clearTimeout(timer);
    }
  }

  async function refreshDisk(manual = false) {
    if (!state.parserReady || busy) return;
    if (!manual && (!autoRefresh.checked || document.hidden || Date.now() < nextCheck)) return;
    setBusy(true);
    document.body.classList.add("checking");
    diskStatus("Проверяем Яндекс Диск…");
    try {
      const meta = await diskRequest("https://cloud-api.yandex.ru/v1/disk/public/resources?" + diskQuery, "json");
      if (!/^[a-f0-9]{64}$/i.test(meta.sha256) || !meta.file || meta.size > 10 * 1024 * 1024) {
        throw new Error("Некорректные метаданные файла");
      }
      const previous = state.data.disk;
      const changed = previous?.hash !== meta.sha256;
      let next = { ...state.data };
      if (changed) {
        diskStatus("Загружаем расписание…");
        const buffer = await diskRequest(meta.file, "arrayBuffer");
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
        const hash = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
        if (hash !== meta.sha256) throw new Error("Контрольная сумма не совпадает");
        const parsed = await parseFile(buffer);
        if (!parsed.groups.length || !Object.values(parsed.days).some(day =>
          Object.values(day).some(lessons => lessons.length))) {
          throw new Error("В файле нет занятий");
        }
        // Заменяем предыдущую версию целиком, включая удалённые на Диске дни.
        const days = { ...next.days };
        for (const iso of previous?.dates || []) delete days[iso];
        Object.assign(days, parsed.days);
        const groups = [...new Set([...parsed.groups, ...Object.values(days).flatMap(Object.keys)])];
        next = { days, groups, files: [...new Set([...next.files, meta.name])],
          updatedAt: new Date().toISOString(), disk: { hash, dates: Object.keys(parsed.days) } };
      }
      next.disk = { ...next.disk, checkedAt: Date.now() };
      await dbPut("data", next);
      state.data = next;
      nextCheck = next.disk.checkedAt + hour;
      if (changed) renderAll();
      const message = changed ? "Расписание обновлено. Файл актуален" : "Файл актуален, изменений нет";
      diskStatus(message);
      if (manual) toast(message);
      else if (changed && previous?.hash) {
        toast("Файл на Диске изменился. Расписание обновлено автоматически");
      }
    } catch (error) {
      console.warn("Яндекс Диск:", error);
      nextCheck = Date.now() + 5 * 60 * 1000;
      const failure = "Не удалось проверить актуальность файла. Попробуйте позже";
      diskStatus(failure);
      if (manual) toast(failure);
    } finally {
      document.body.classList.remove("checking");
      setBusy(false);
    }
  }

  function setAutoRefresh(enabled) {
    autoRefresh.checked = enabled;
    localStorage.setItem("diskAuto", enabled ? "on" : "off");
  }

  function initDisk() {
    const defaultOn = !!state.data.disk || state.data.files.every(name => name === "3 курс.xlsx");
    autoRefresh.checked = (localStorage.getItem("diskAuto") ?? (defaultOn ? "on" : "off")) === "on";
    // Каждый новый запуск проверяет файл сразу. Далее — раз в час.
    nextCheck = 0;
    diskStatus();
    document.querySelectorAll(".disk-refresh").forEach(button =>
      button.addEventListener("click", () => refreshDisk(true)));
    autoRefresh.addEventListener("change", () => {
      setAutoRefresh(autoRefresh.checked);
      refreshDisk();
    });
    document.addEventListener("visibilitychange", () => refreshDisk());
    window.addEventListener("online", () => { nextCheck = 0; refreshDisk(); });
    setInterval(() => refreshDisk(), 60000);
    refreshDisk();
  }

  // ---------- Загрузка файлов ----------
  async function handleFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) =>
      /\.(xlsx|xlsm|xls)$/i.test(f.name) && !f.name.startsWith("~$")
    );
    if (!files.length) { toast("Нет подходящих .xlsx файлов"); return; }
    if (!state.parserReady) { toast("Парсер ещё не готов, попробуйте ещё раз"); return; }

    let added = 0;
    for (const file of files) {
      try {
        const buffer = await file.arrayBuffer();
        showBoot(`Читаем «${file.name}»…`);
        const parsed = await parseFile(buffer);
        if (!parsed || (!parsed.days || !Object.keys(parsed.days).length)) {
          toast(`Не удалось найти расписание в «${file.name}»`);
          continue;
        }
        mergeFile(parsed, file.name);
        added++;
      } catch (e) {
        console.error(e);
        toast(`Ошибка при разборе «${file.name}»`);
      }
    }
    hideBoot();
    if (added) {
      nextCheck = 0;
      setAutoRefresh(false);
      diskStatus("Автообновление выключено после ручной загрузки");
      await dbPut("data", state.data);
      // если выбранная дата не в диапазоне, выбираем сегодня
      state.selectedDate = state.selectedDate || todayISO();
      renderAll();
      toast(`Загружено файлов: ${added}. Даты объединены.`);
    }
  }

  // ---------- Очистка ----------
  async function clearAll() {
    setAutoRefresh(false);
    state.data = { days: {}, groups: [], files: [], updatedAt: null };
    state.selectedGroup = null;
    state.selectedDate = todayISO();
    nextCheck = 0;
    await dbClear();
    diskStatus();
    renderAll();
    toast("Расписание очищено");
  }

  // ---------- Init ----------
  async function init() {
    setupColorGrid();
    applyTheme();
    // restore data
    try {
      const saved = await dbGet("data");
      if (saved) {
        state.data = {
          days: saved.days || {},
          groups: saved.groups || [],
          files: saved.files || [],
          updatedAt: saved.updatedAt || null,
          disk: saved.disk || null,
        };
      }
    } catch (e) { console.warn("DB restore fail", e); }

    // restore preferences (выбранная группа/дата)
    try {
      const prefs = await dbGet("prefs");
      if (prefs) {
        if (prefs.group && (state.data.groups || []).includes(prefs.group)) state.selectedGroup = prefs.group;
        if (prefs.date) state.selectedDate = prefs.date;
      }
    } catch (e) { console.warn("DB prefs restore fail", e); }

    state.selectedDate = state.selectedDate || todayISO();
    renderAll();
    startLessonClock();
    setBusy(true);
    if (Object.keys(state.data.days).length) hideBoot();
    boot();

    // события
    $("#settingsBtn").addEventListener("click", openSettings);
    $("#emptyUploadBtn").addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async (e) => {
      if (busy) {
        fileInput.value = "";
        toast("Дождитесь обновления и выберите файл ещё раз");
        return;
      }
      setBusy(true);
      try {
        await handleFiles(e.target.files);
      } finally {
        fileInput.value = "";
        setBusy(false);
      }
    });

    // навигация по неделям и выбор даты
    setupWeekSwipe();
    prevWeekBtn.addEventListener("click", () => shiftWeek(-1));
    nextWeekBtn.addEventListener("click", () => shiftWeek(1));
    todayBtn.addEventListener("click", () => selectDate(todayISO()));
    datePickBtn.addEventListener("click", openDatePicker);
    dateInput.addEventListener("change", () => {
      if (dateInput.value) selectDate(dateInput.value);
    });

    // настройки
    $("#closeSettingsBtn").addEventListener("click", () => { settingsOverlay.close(); });
    $("#loadFileBtn2").addEventListener("click", () => { settingsOverlay.close(); fileInput.click(); });
    $("#clearAllBtn2").addEventListener("click", async () => {
      if (confirm("Очистить всё расписание?")) {
        await clearAll();
        settingsOverlay.close();
      }
    });
    settingsOverlay.addEventListener("close", () => document.body.append(toastEl));
    settingsOverlay.addEventListener("click", (e) => {
      if (e.target === settingsOverlay) settingsOverlay.close();
    });
    themeSwitch.addEventListener("change", () => {
      localStorage.setItem("rc-theme", themeSwitch.checked ? "dark" : "light");
      applyTheme();
    });

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW:", e));
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
