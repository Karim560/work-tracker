/* XMP client tracker: the page. All data goes in with textContent, never innerHTML. */
(function () {
  "use strict";
  var T = globalThis.XMPTracker;

  var LOCALE = "ar-EG-u-nu-latn";
  var fullDate = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long", year: "numeric" });
  var weekDate = new Intl.DateTimeFormat(LOCALE, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  var monthName = new Intl.DateTimeFormat(LOCALE, { month: "long", year: "numeric" });
  var logTime = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone: "Africa/Cairo" });

  var ERRORS = {
    auth: "الرمز غير صحيح. تحقّقوا منه وحاولوا مرة أخرى.",
    throttled: "محاولات كثيرة. انتظروا عشر دقائق ثم حاولوا مرة أخرى.",
    forbidden: "هذا الإجراء غير متاح لكم.",
    invalid: "تعذّر الحفظ لأن إحدى القيم غير صالحة.",
    conflict: "عُدّل هذا السجل من الطرف الآخر. راجِعوا القيم ثم احفظوا مرة أخرى.",
    not_found: "لم يعد هذا السجل موجودًا.",
    busy: "الخدمة مشغولة الآن. حاولوا بعد لحظات.",
    server: "حدث خطأ في الخدمة. حاولوا مرة أخرى.",
    network: "تعذّر الاتصال. تحقّقوا من الإنترنت ثم حاولوا مرة أخرى."
  };
  /* the client is addressed in the plural, Karim in the singular */
  var OWNER_ERRORS = {
    forbidden: "هذا الإجراء غير متاح لك.",
    conflict: "عُدّل هذا السجل من الطرف الآخر. راجِع القيم ثم احفظ مرة أخرى.",
    busy: "الخدمة مشغولة الآن. حاول بعد لحظات.",
    server: "حدث خطأ في الخدمة. حاول مرة أخرى.",
    network: "تعذّر الاتصال. تحقّق من الإنترنت ثم حاول مرة أخرى."
  };
  var FIELD_LABELS = {
    month: "الشهر", name: "اسم الفيديو", status: "المرحلة", brief: "المطلوب في الفيديو",
    materialUrl: "رابط المواد", wanted: "موعد تسليم الفيديو", shoot: "موعد التصوير",
    materialDate: "موعد رفع المواد", due: "موعد تسليم الفيديو", url: "رابط الفيديو", feedback: "التعديلات المطلوبة",
    person: "الاسم", shootTime: "وقت التصوير", materialTime: "وقت رفع المواد", wantedTime: "وقت تسليم الفيديو", dueTime: "وقت تسليم الفيديو"
  };
  /* isolated left to right, or Arabic text shows it as //:https */
  var HTTPS = "\u2066https://\u2069";
  var TAP_GUARD_MS = 500;
  var CONFIRM_AFTER_MS = 700;
  var LINK_HELP = "ألصقوا رابط مجلد جوجل درايف، وتأكّدوا من أنه متاح لمن لديه الرابط.";
  var OWNER_LINK_HELP = "ألصق رابط جوجل درايف، وتأكّد من أنه متاح لمن لديه الرابط.";
  var VIDEO_DEFAULTS = {
    name: "", status: "to_shoot", brief: "", materialUrl: "", wanted: "", shoot: "", materialDate: "", due: "", url: "",
    shootTime: "", materialTime: "", wantedTime: "", dueTime: ""
  };
  var NULLABLE = ["materialUrl", "wanted", "shoot", "materialDate", "due", "url",
    "shootTime", "materialTime", "wantedTime", "dueTime"];
  var PERSON_KEY = "xmp-tracker:person";

  var params = new URLSearchParams(location.search);
  var slug = params.get("c") || null;
  var code = "";
  var person = "";
  var composers = {};
  var expanded = {};
  var toggles = {};
  var cardNodes = {};
  var stamps = [];
  var state = null;
  var seen = "";
  var requestNumber = 0;
  var saving = false;
  var heldUntil = 0;
  var unsaved = null;
  var closeRequest = null;
  var lastRefresh = 0;
  var ui = { month: null, filter: "all", view: "list", day: null, older: false };
  var nodes = {};

  function byId(id) { return document.getElementById(id); }
  var lockView = byId("lock"), appView = byId("app"), form = byId("form"), input = byId("code"),
    submit = byId("submit"), message = byId("message"), retry = byId("retry"), dialog = byId("dialog"),
    toast = byId("toast"), nameInput = byId("person");

  /* ---------- storage and transport ---------- */

  function storeKey(role) { return role === "owner" ? "xmp-tracker:owner" : "xmp-tracker:code:" + (slug || "client"); }
  function stored(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function keep(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* private mode */ } }
  function forget(key) { try { localStorage.removeItem(key); } catch (e) { /* private mode */ } }

  var REPLY_LIMIT_MS = 40000;
  async function call(action, args, useCode) {
    /* a server that never answers must not leave the form locked */
    var limit = new AbortController();
    var timer = setTimeout(function () { limit.abort(); }, REPLY_LIMIT_MS);
    var body = Object.assign({ action: action, code: useCode || code, slug: slug, person: person }, args || {});
    try {
      var response = await fetch(globalThis.TRACKER_API, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(body),
        cache: "no-store",
        credentials: "omit",
        redirect: "follow",
        signal: limit.signal
      });
      var result = await response.json();
      if (!result || typeof result.ok !== "boolean") throw new Error("shape");
      return result;
    } catch (e) {
      return { ok: false, error: "network" };
    } finally {
      clearTimeout(timer);
    }
  }

  function errorText(result) {
    if (result.error === "invalid" && FIELD_LABELS[result.field]) return "القيمة غير صالحة في الحقل «" + FIELD_LABELS[result.field] + "».";
    var own = state && state.role === "owner" && OWNER_ERRORS[result.error];
    return own || ERRORS[result.error] || ERRORS.server;
  }

  /* ---------- small DOM helpers ---------- */

  function el(tag, className, children) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    [].concat(children === undefined || children === null ? [] : children).forEach(function (child) {
      if (child !== null && child !== undefined && child !== false) node.append(child);
    });
    return node;
  }
  function fill(node, children) { node.replaceChildren.apply(node, children.filter(Boolean)); }
  function nameNode(tag, className, text) { return el(tag, className, el("bdi", "", text)); }
  function button(className, text, onClick, label) {
    var node = el("button", className, text);
    node.type = "button";
    if (label) node.setAttribute("aria-label", label);
    if (onClick) node.addEventListener("click", function () { onClick(node); });
    return node;
  }
  function link(url, className, text, label) {
    var a = el("a", className, text);
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.setAttribute("aria-label", label);
    return a;
  }
  function date(iso) { return fullDate.format(T.parseISO(iso)); }
  function dateTime(iso, time) { return date(iso) + (time ? " · " + T.timeText(time) : ""); }
  function overdue(v) { return T.isOverdue(v, state.today, state.now); }
  function newRequestId() { return "r" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10); }
  function avatar(name) {
    var a = T.avatar(name);
    var node = el("span", "avatar colour-" + a.colour, a.initial);
    node.setAttribute("aria-hidden", "true");
    return node;
  }
  /* relative times are refreshed in place every minute, without redrawing */
  function when(iso) {
    var at = Date.parse(iso);
    if (isNaN(at)) return null;
    var node = el("span", "when-said", T.agoText(at, Date.now()) || logTime.format(at));
    stamps.push({ node: node, at: at });
    return node;
  }
  function tick() {
    stamps.forEach(function (s) { s.node.textContent = T.agoText(s.at, Date.now()) || logTime.format(s.at); });
  }
  function isOwner() { return state.role === "owner"; }
  function you(plural, singular) { return isOwner() ? singular : plural; }

  /* the second tap of a double tap must not land on what moved underneath */
  function holdTaps() { heldUntil = Date.now() + TAP_GUARD_MS; }
  function reveal(node, block) {
    if (!node || !node.scrollIntoView) return;
    var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollIntoView({ block: block, behavior: calm ? "auto" : "smooth" });
  }
  function limitText(control, max, one) {
    return String(control.value).length < max ? "" : (one ? "بلغت" : "بلغتم") + " الحد الأقصى (" + T.charCountText(max) + ")";
  }

  var toastTimer = null;
  function say(text) {
    toast.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.textContent = ""; }, 4000);
  }

  /* ---------- the dialog: every form goes through here ---------- */

  function closeDialog() {
    if (dialog.open) { dialog.close(); holdTaps(); }
    unsaved = null;
    closeRequest = null;
    dialog.replaceChildren();
    saving = false;
  }

  /*
   * spec: {title, note, extra, groupLabel, fields, submitText, request(values, before) -> {action, args} | null,
   *        fresh(state) -> {values, stop} | null, remove: {action, args()}, done(result), saved}
   * field: {key, label, type, options, help, required, max, time: key of the optional time beside a date, group: inside the titled group}
   */
  function openDialog(spec) {
    var before = Object.assign({}, spec.values);
    var requestId = newRequestId();
    var controls = {}, rows = {}, clears = {}, errors = {};
    var warned = false;
    var error = el("p", "form-error");
    error.setAttribute("role", "alert");

    function read() {
      var values = {};
      Object.keys(controls).forEach(function (key) { values[key] = String(controls[key].value).trim(); });
      return values;
    }
    function refreshVisibility() {
      var values = read();
      Object.keys(clears).forEach(function (key) { clears[key].hidden = !values[key]; });
    }
    function changed() {
      var values = read();
      return Object.keys(values).some(function (key) { return values[key] !== String(before[key] || "").trim(); });
    }
    function unmark(key) {
      errors[key].textContent = "";
      controls[key].setAttribute("aria-invalid", "false");
    }

    var fields = (spec.fields || []).map(function (f) {
      var id = "f-" + f.key;
      var control;
      if (f.type === "select") {
        control = el("select", "", f.options.map(function (option) {
          var node = el("option", "", option[1]);
          node.value = option[0];
          return node;
        }));
      } else if (f.type === "textarea") {
        control = el("textarea");
        control.rows = 3;
      } else {
        control = el("input");
        control.type = f.type || "text";
        if (f.type === "url") { control.dir = "ltr"; control.placeholder = "https://"; control.inputMode = "url"; }
      }
      control.id = id;
      control.value = before[f.key] === undefined ? "" : before[f.key];
      if (f.max) control.maxLength = f.max;
      if (f.required) control.required = true;
      controls[f.key] = control;
      var time = null;
      if (f.time) {
        time = el("input", "time");
        time.type = "time";
        time.id = "f-" + f.time;
        time.value = before[f.time] || "";
        time.setAttribute("aria-label", "الساعة (اختيارية): " + FIELD_LABELS[f.time]);
        controls[f.time] = time;
      }

      var label = el("label", "", f.label);
      label.htmlFor = id;
      var hint = el("p", "help", f.help || "");
      hint.id = id + "-help";
      var problem = el("p", "form-error field-error");
      problem.id = id + "-error";
      problem.setAttribute("role", "alert");
      errors[f.key] = problem;
      control.setAttribute("aria-describedby", problem.id + " " + hint.id);
      var limit = f.max ? el("p", "help limit") : null;
      if (limit) limit.setAttribute("role", "status");
      function edited() {
        unmark(f.key);
        warned = false;
        if (limit) limit.textContent = limitText(control, f.max, state && isOwner());
        refreshVisibility();
      }
      [control, time].forEach(function (node) {
        if (!node) return;
        node.addEventListener("input", edited);
        node.addEventListener("change", edited);
      });
      if (limit) limit.textContent = limitText(control, f.max, state && isOwner());
      var clear = f.type === "date" ? button("clear", "مسح الموعد", function () {
        control.value = "";
        if (time) time.value = "";
        edited();
      }, "مسح " + f.label) : null;
      if (clear) clears[f.key] = clear;
      function part(text, box) {
        var small = el("label", "", text);
        small.htmlFor = box.id;
        return el("div", "part", [small, box]);
      }
      var boxes = time ? el("div", "control with-time", [part("التاريخ", control), part("الساعة (اختيارية)", time), clear])
        : el("div", "control", [control, clear]);
      rows[f.key] = el("div", "field", [label, boxes, problem, limit, hint]);
      return rows[f.key];
    });

    var grouped = fields.filter(function (node, i) { return spec.fields[i].group; });
    if (grouped.length) {
      var at = fields.indexOf(grouped[0]);
      var box = el("fieldset", "group", [el("legend", "", spec.groupLabel)].concat(grouped));
      fields = fields.filter(function (node) { return grouped.indexOf(node) < 0; });
      fields.splice(at, 0, box);
    }

    var save = el("button", "button primary", spec.submitText || "حفظ");
    save.type = "submit";
    var cancel = button("button", "إلغاء", function () { if (!saving) closeDialog(); });

    function setSaving(on) {
      saving = on;
      save.disabled = on;
      cancel.disabled = on;
      if (remove) remove.disabled = on;
      save.textContent = on ? "جارٍ الحفظ…" : spec.submitText || "حفظ";
    }

    async function send(request) {
      setSaving(true);
      error.textContent = "";
      warned = false;
      /* one id per form: a retry after a lost reply does not add twice */
      if (/^add/.test(request.action)) request.args.requestId = requestId;
      var result = await call(request.action, request.args);
      setSaving(false);
      if (result.ok) {
        closeDialog();
        apply(result.state);
        say(/^delete/.test(request.action) ? "تم الحذف" : spec.saved || "تم الحفظ");
        if (spec.done && !/^delete/.test(request.action)) spec.done(result);
        return;
      }
      error.textContent = errorText(result) + (result.error === "network" ? you(" لم يُفقد ما كتبتموه.", " لم يُفقد ما كتبته.") : "");
      if (result.state) apply(result.state);
      if (result.error === "conflict" && spec.fresh && result.state) {
        var fresh = spec.fresh(result.state);
        if (!fresh) { error.textContent = ERRORS.not_found; return; }
        var merged = T.rebase(before, read(), fresh.values);
        Object.keys(merged.values).forEach(function (key) { controls[key].value = merged.values[key]; });
        before = Object.assign({}, fresh.values);
        refreshVisibility();
        if (fresh.stop) {
          save.disabled = true;
          error.textContent = fresh.stop;
          return;
        }
        if (merged.clashes.length) {
          error.textContent += " القيم الحالية: " + merged.clashes.map(function (key) {
            return (FIELD_LABELS[key] || key) + " = " + (fresh.values[key] || "فارغ");
          }).join("، ");
        }
      }
    }

    var armed = 0;
    var remove = spec.remove ? button("button danger", "حذف", function (node) {
      if (saving) return;
      if (!armed) {
        armed = Date.now();
        node.textContent = you("اضغطوا مرة أخرى لتأكيد الحذف", "اضغط مرة أخرى لتأكيد الحذف");
        return;
      }
      if (Date.now() - armed < CONFIRM_AFTER_MS) return;
      send(spec.remove());
    }) : null;

    var title = el("h2", "", spec.title);
    title.id = "dialog-title";
    var body = el("form", "", [
      title,
      spec.note ? el("p", "note", spec.note) : null,
      spec.extra || null,
      el("div", "fields", fields),
      error,
      el("div", "dialog-actions", [save, cancel]),
      remove
    ]);
    body.noValidate = true;
    body.addEventListener("submit", function (event) {
      event.preventDefault();
      if (saving) return;
      var values = read();
      var problem = (spec.fields || []).filter(function (f) {
        if (f.required && !values[f.key]) return true;
        if (f.time && values[f.time] && !values[f.key]) return true;
        return f.type === "url" && values[f.key] && !/^https:\/\//i.test(values[f.key]);
      })[0];
      error.textContent = "";
      Object.keys(errors).forEach(unmark);
      if (problem) {
        errors[problem.key].textContent = problem.type === "url" && values[problem.key] ? "يجب أن يبدأ الرابط بـ " + HTTPS
          : problem.time && values[problem.time] && !values[problem.key] ? you("أضيفوا", "أضف") + " التاريخ مع الوقت في «" + problem.label + "»."
            : "يُرجى تعبئة الحقل «" + problem.label + "».";
        controls[problem.key].setAttribute("aria-invalid", "true");
        controls[problem.key].focus();
        reveal(rows[problem.key], "nearest");
        return;
      }
      var request = spec.request(values, before);
      if (!request) { closeDialog(); return; }
      send(request);
    });

    dialog.replaceChildren(body);
    refreshVisibility();
    dialog.showModal();
    holdTaps();
    unsaved = changed;
    /* Escape or the phone's back button: typed changes need a second press */
    closeRequest = function () {
      if (saving) return;
      if (!warned && changed()) {
        warned = true;
        error.textContent = state && isOwner() ? "لديك تغييرات غير محفوظة. اضغط رجوع مرة أخرى للإغلاق."
          : "لديكم تغييرات غير محفوظة. اضغطوا رجوع مرة أخرى للإغلاق.";
        reveal(error, "nearest");
        return;
      }
      closeDialog();
    };
  }

  dialog.addEventListener("cancel", function (event) {
    event.preventDefault();
    if (closeRequest) closeRequest();
  });
  document.addEventListener("click", function (event) {
    /* detail 0: the keyboard */
    if (event.detail === 0 || Date.now() >= heldUntil) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener("beforeunload", function (event) {
    if (!dialog.open || !unsaved || !unsaved()) return;
    event.preventDefault();
    event.returnValue = "";
  });

  /* ---------- forms ---------- */

  function findVideo(source, id) { return source.videos.filter(function (v) { return v.id === id; })[0] || null; }

  /* the form has one delivery field: Karim writes "due", the client "wanted"; each starts from what the card shows */
  function deliveryKey() { return isOwner() ? "due" : "wanted"; }

  function videoValues(video) {
    var values = {};
    Object.keys(VIDEO_DEFAULTS).forEach(function (key) { values[key] = video[key] || VIDEO_DEFAULTS[key]; });
    var key = deliveryKey(), other = isOwner() ? "wanted" : "due";
    if (!video[key] && video[other]) {
      values[key] = video[other];
      values[key + "Time"] = video[other + "Time"] || "";
    }
    return values;
  }

  /* form text to API values: empty dates and links become null */
  function toApi(values) {
    var out = {};
    Object.keys(values).forEach(function (key) {
      out[key] = NULLABLE.indexOf(key) >= 0 && !values[key] ? null : values[key];
    });
    return out;
  }

  function deriveMonth(values) { return (values.due || values.wanted || state.today).slice(0, 7); }

  function videoFields(editing) {
    var due = deliveryKey();
    var fields = [
      { key: "name", label: FIELD_LABELS.name, required: true, max: 120 },
      { key: "brief", label: FIELD_LABELS.brief, type: "textarea", max: 3000 },
      { key: "shoot", label: FIELD_LABELS.shoot, type: "date", time: "shootTime", group: true },
      { key: "materialDate", label: FIELD_LABELS.materialDate, type: "date", time: "materialTime", group: true },
      { key: due, label: FIELD_LABELS[due], type: "date", time: due + "Time", group: true },
      { key: "materialUrl", label: FIELD_LABELS.materialUrl, type: "url", help: "إن كانت المواد جاهزة", max: 1000 }
    ];
    if (editing && isOwner()) {
      fields.push(
        { key: "url", label: FIELD_LABELS.url, type: "url", max: 1000 },
        { key: "status", label: FIELD_LABELS.status, type: "select", options: T.STATUSES.map(function (s) { return [s, T.statusLabel(s)]; }) }
      );
    }
    return fields;
  }

  function pick(values, fields) {
    var out = {};
    fields.forEach(function (f) {
      out[f.key] = values[f.key];
      if (f.time) out[f.time] = values[f.time] || "";
    });
    return out;
  }

  var DATES_GROUP = "المواعيد (اختيارية)";

  function addVideoForm(shootDay) {
    var fields = videoFields(false);
    var known = [];
    openDialog({
      title: "إضافة فيديو",
      note: you("يكفي اسم الفيديو، ويمكنكم إكمال الباقي لاحقًا.", "يكفي اسم الفيديو، ويمكنك إكمال الباقي لاحقًا."),
      groupLabel: DATES_GROUP,
      fields: fields,
      values: pick(Object.assign({}, VIDEO_DEFAULTS, { shoot: shootDay || "" }), fields),
      submitText: "إضافة",
      saved: "تمت إضافة الفيديو",
      request: function (typed) {
        var video = { month: deriveMonth(typed) };
        var api = toApi(typed);
        Object.keys(api).forEach(function (key) {
          if (api[key] !== null && api[key] !== "") video[key] = api[key];
        });
        known = state.videos.map(function (v) { return v.id; });
        return { action: "addVideo", args: { video: video } };
      },
      done: function () {
        ui.filter = "all";
        ui.view = "list";
        render();
        var added = state.videos.filter(function (v) { return known.indexOf(v.id) < 0; }).pop();
        if (!added || !cardNodes[added.id]) return;
        reveal(cardNodes[added.id], "start");
        toggles[added.id].focus({ preventScroll: true });
      }
    });
  }

  function editVideoForm(id) {
    var video = findVideo(state, id);
    if (!video) return;
    var current = video;
    var fields = videoFields(true);
    openDialog({
      title: "تعديل الفيديو",
      groupLabel: DATES_GROUP,
      fields: fields,
      values: pick(videoValues(video), fields),
      request: function (typed, before) {
        var patch = toApi(T.changedFields(before, typed));
        var key = deliveryKey(), time = key + "Time";
        /* a borrowed date is saved only once it is touched, and then together with its time */
        if (!current[key] && (patch[key] !== undefined || patch[time] !== undefined)) {
          patch[key] = typed[key] || null;
          patch[time] = typed[time] || null;
        }
        if (patch[key] !== undefined && deriveMonth(typed) !== current.month) patch.month = deriveMonth(typed);
        return Object.keys(patch).length ? { action: "updateVideo", args: { id: id, rev: current.rev, patch: patch } } : null;
      },
      fresh: function (next) {
        var now = findVideo(next, id);
        if (!now) return null;
        current = now;
        return { values: pick(videoValues(now), fields) };
      },
      remove: isOwner() ? function () { return { action: "deleteVideo", args: { id: id, rev: current.rev } }; } : null
    });
  }

  function stageMoved() {
    return you("تغيّرت مرحلة هذا الفيديو. أغلقوا النافذة وراجعوا البطاقة.", "تغيّرت مرحلة هذا الفيديو. أغلق النافذة وراجع البطاقة.");
  }

  /* رفعتُ المواد / وصلت المواد, and إرسال الفيديو للعميل: one link and done */
  function linkForm(id, step) {
    var video = findVideo(state, id);
    if (!video) return;
    var rev = video.rev, status = video.status;
    var material = step === "material";
    var key = material ? "materialUrl" : "url";
    var shared = material ? T.safeUrl(state.client.materialUrl) : null;
    var values = {};
    values[key] = video[key] || "";
    openDialog({
      title: material ? you("رفعتُ المواد", "وصلت المواد") : "إرسال الفيديو للعميل",
      note: material ? "«" + video.name + "»"
        : "سيظهر رابط الفيديو في هذه الصفحة لدى " + state.client.name + "، ليعتمدوه أو يطلبوا تعديلًا. لا تُرسَل إليهم رسالة، فأبلغهم بنفسك.",
      extra: !material ? nameNode("p", "video-name", video.name)
        : shared ? link(shared, "card-link", "فتح المجلد المشترك", "فتح المجلد المشترك للمواد") : null,
      fields: [{
        key: key, label: material ? "رابط المواد على Drive" : FIELD_LABELS.url, type: "url", max: 1000,
        required: material ? !video[key] && !shared : true,
        help: (shared && !video[key] ? you("اتركوه فارغًا إن رفعتم المواد في المجلد المشترك. ", "اتركه فارغًا إن كانت المواد في المجلد المشترك. ") : "") +
          (material ? you(LINK_HELP, OWNER_LINK_HELP) : OWNER_LINK_HELP)
      }],
      values: values,
      submitText: "تأكيد",
      saved: material ? "تم تسجيل رفع المواد" : "أُرسل الفيديو إلى العميل",
      request: function (typed) {
        var args = { id: id, rev: rev, step: step };
        if (typed[key]) args[key] = typed[key];
        return { action: "advanceVideo", args: args };
      },
      fresh: function (next) {
        var now = findVideo(next, id);
        if (!now) return null;
        rev = now.rev;
        var out = {};
        out[key] = now[key] || "";
        return { values: out, stop: now.status !== status ? stageMoved() : "" };
      }
    });
  }

  function reviewForm(id, decision) {
    var video = findVideo(state, id);
    if (!video) return;
    var rev = video.rev;
    var approve = decision === "approve";
    openDialog({
      title: approve ? "اعتماد الفيديو" : "طلب تعديل",
      note: approve ? "باعتمادكم «" + video.name + "» يُسجَّل الفيديو مُسلَّمًا. هذا اعتماد نهائي عن الجميع، وللتراجع عنه أبلغوا كريم." : "اكتبوا التعديلات المطلوبة على «" + video.name + "».",
      fields: approve ? [] : [{ key: "feedback", label: FIELD_LABELS.feedback, type: "textarea", required: true, max: 2000 }],
      values: approve ? {} : { feedback: "" },
      submitText: approve ? "تأكيد الاعتماد" : "إرسال التعديلات",
      saved: approve ? "تم اعتماد الفيديو" : "وصلت التعديلات",
      request: function (typed) {
        var args = { id: id, rev: rev, decision: decision };
        if (!approve) args.feedback = typed.feedback;
        return { action: "reviewVideo", args: args };
      },
      fresh: function (next) {
        var now = findVideo(next, id);
        if (!now) return null;
        rev = now.rev;
        return { values: approve ? {} : { feedback: "" }, stop: now.status !== "client_review" ? stageMoved() : "" };
      }
    });
  }

  /* a button that needs no dialog */
  async function quick(id, node, action, args, done) {
    var video = findVideo(state, id);
    if (!video || saving) return;
    saving = true;
    node.disabled = true;
    node.textContent = "جارٍ الحفظ…";
    requestNumber += 1;
    var result = await call(action, Object.assign({ id: id, rev: video.rev }, args(video)));
    saving = false;
    if (!state) return;
    if (result.state) apply(result.state);
    render();
    holdTaps();
    if (toggles[id]) toggles[id].focus();
    say(result.ok ? done : errorText(result));
  }

  function startEditing(id, node) {
    quick(id, node, "advanceVideo", function () { return { step: "start" }; }, "بدأ المونتاج");
  }

  function confirmDate(id, node) {
    quick(id, node, "updateVideo", function (video) {
      return { patch: { due: video.wanted, dueTime: video.wantedTime || null } };
    }, "تم تأكيد الموعد");
  }

  /* while the video is still being shot: when will the material arrive */
  function materialDateForm(id) {
    var video = findVideo(state, id);
    if (!video) return;
    var rev = video.rev, status = video.status;
    function values(v) { return { materialDate: v.materialDate || "", materialTime: v.materialTime || "" }; }
    openDialog({
      title: "موعد رفع المواد",
      note: you("متى سترفعون مواد «", "متى سيرفع العميل مواد «") + video.name + "»؟",
      /* a date already set may be cleared */
      fields: [{ key: "materialDate", time: "materialTime", label: FIELD_LABELS.materialDate, type: "date", required: !video.materialDate }],
      values: values(video),
      saved: "تم حفظ موعد رفع المواد",
      request: function (typed, before) {
        var patch = toApi(T.changedFields(before, typed));
        return Object.keys(patch).length ? { action: "updateVideo", args: { id: id, rev: rev, patch: patch } } : null;
      },
      fresh: function (next) {
        var now = findVideo(next, id);
        if (!now) return null;
        rev = now.rev;
        return { values: values(now), stop: now.status !== status ? stageMoved() : "" };
      }
    });
  }

  function folderForm() {
    openDialog({
      title: "رابط مجلد المواد",
      fields: [{ key: "materialUrl", label: "رابط المجلد المشترك", type: "url", help: OWNER_LINK_HELP, max: 1000 }],
      values: { materialUrl: state.client.materialUrl || "" },
      request: function (typed, before) {
        var patch = toApi(T.changedFields(before, typed));
        return Object.keys(patch).length ? { action: "updateClient", args: { patch: patch } } : null;
      }
    });
  }

  function nameForm() {
    openDialog({
      title: "تغيير الاسم",
      note: you("يظهر اسمكم بجانب كل ما تضيفونه أو تكتبونه.", "يظهر اسمك بجانب كل ما تضيفه أو تكتبه."),
      fields: [{ key: "person", label: "الاسم", required: true, max: 40 }],
      values: { person: person },
      request: function (typed) {
        person = typed.person;
        keep(PERSON_KEY, person);
        render();
        say("تم تغيير الاسم");
        return null;
      }
    });
  }

  /* ---------- comments ---------- */

  /* one composer per video, kept across redraws so typed text is never lost */
  function composer(videoId) {
    if (composers[videoId]) return composers[videoId];
    var box = el("textarea", "comment-input");
    box.rows = 1;
    box.maxLength = 2000;
    box.placeholder = you("اكتبوا تعليقًا…", "اكتب تعليقًا…");
    box.setAttribute("aria-label", you("اكتبوا تعليقًا", "اكتب تعليقًا"));
    var status = el("p", "comment-status");
    status.setAttribute("role", "status");
    var send = button("button send", "إرسال", function () { sendComment(videoId); });
    var limit = el("p", "help limit");
    limit.setAttribute("role", "status");
    var one = isOwner();
    function grow() {
      limit.textContent = limitText(box, box.maxLength, one);
      box.style.height = "auto";
      if (box.scrollHeight) box.style.height = box.scrollHeight + 2 + "px";
    }
    box.addEventListener("input", grow);
    composers[videoId] = {
      box: box, send: send, status: status, grow: grow, busy: false, requestId: null,
      node: el("div", "composer", [el("div", "compose-row", [box, send]), limit, status])
    };
    return composers[videoId];
  }

  async function sendComment(videoId) {
    var c = composer(videoId);
    var text = c.box.value.trim();
    if (c.busy || !text) return;
    c.busy = true;
    c.requestId = c.requestId || newRequestId();
    c.box.readOnly = true;
    c.send.disabled = true;
    c.send.textContent = "جارٍ الإرسال";
    c.status.textContent = "";
    var result = await call("addComment", { videoId: videoId, text: text, requestId: c.requestId });
    c.busy = false;
    c.box.readOnly = false;
    c.send.disabled = false;
    if (!state) return;
    if (!result.ok) {
      c.send.textContent = "إعادة المحاولة";
      c.status.textContent = "لم يُرسَل التعليق. " + errorText(result);
      return;
    }
    c.send.textContent = "إرسال";
    c.requestId = null;
    /* if an earlier try had arrived with other wording, keep the new text in the box */
    var arrived = (result.state.comments || []).some(function (x) {
      return x.videoId === videoId && x.text.trim() === text.replace(/\r\n?/g, "\n");
    });
    if (arrived) { c.box.value = ""; c.grow(); }
    else c.status.textContent = "وصل نص سابق. " + you("اضغطوا", "اضغط") + " «إرسال» لإضافة النص الحالي.";
    requestNumber += 1;
    apply(result.state);
  }

  async function deleteComment(id) {
    requestNumber += 1;
    var result = await call("deleteComment", { id: id });
    if (!state) return;
    if (result.state) apply(result.state);
    holdTaps();
    say(result.ok ? "تم الحذف" : errorText(result));
  }

  function commentNode(comment) {
    var armed = 0;
    var remove = T.canDeleteComment(comment, state.role, person) ? button("delete-comment", "حذف", function (node) {
      if (!armed) { armed = Date.now(); node.textContent = "تأكيد الحذف"; return; }
      if (Date.now() - armed < CONFIRM_AFTER_MS) return;
      node.disabled = true;
      deleteComment(comment.id);
    }, "حذف تعليق " + comment.person) : null;
    return el("li", "comment", [
      avatar(comment.person),
      el("div", "bubble", [
        el("p", "comment-head", [
          el("strong", "", el("bdi", "", comment.person)),
          comment.by === "owner" ? el("span", "xmp", "XMP") : null,
          when(comment.at)
        ]),
        el("p", "text", el("bdi", "", comment.text)),
        remove
      ])
    ]);
  }

  function commentsOf(id) { return (state.comments || []).filter(function (c) { return c.videoId === id; }); }

  function commentsBlock(v) {
    var list = commentsOf(v.id);
    return el("div", "comments", [
      el("h4", "", "التعليقات (" + list.length + ")"),
      list.length ? el("ul", "", list.map(commentNode)) : null,
      composer(v.id).node
    ]);
  }

  /* ---------- page ---------- */

  /* "now" moves every minute; redraw only when data changes or something becomes late */
  function signature(next) {
    return JSON.stringify(Object.assign({}, next, { now: null })) +
      next.videos.filter(function (v) { return T.isOverdue(v, next.today, next.now); }).map(function (v) { return v.id; }).join();
  }

  function apply(next) {
    var text = signature(next);
    var first = !state || !appView.children.length;
    state = next;
    if (first) { seen = text; build(); render(); }
    else if (text !== seen) { seen = text; render(); }
  }

  /* permanent skeleton; render() fills it */
  function build() {
    nodes = {};
    var logo = el("img", "logo-small");
    logo.src = "assets/logo-big.webp";
    logo.alt = "XMP";
    logo.width = 600;
    logo.height = 233;
    nodes.title = el("h1", "latin", "Work Tracker");
    nodes.title.dir = "ltr";
    nodes.title.tabIndex = -1;
    nodes.under = el("div", "under");
    nodes.missing = el("p", "empty");
    nodes.stale = el("p", "stale");
    nodes.stale.setAttribute("role", "status");

    nodes.previous = button("nav back", el("span", "chevron"), function () { moveMonth(-1); }, "الشهر السابق");
    nodes.next = button("nav forward", el("span", "chevron"), function () { moveMonth(1); }, "الشهر التالي");
    nodes.monthLabel = el("h2", "month-name");
    nodes.monthLabel.setAttribute("aria-live", "polite");
    var switcher = el("nav", "months", [nodes.previous, nodes.monthLabel, nodes.next]);
    switcher.setAttribute("aria-label", "الأشهر");

    nodes.add = button("button primary add", "إضافة فيديو", function () { addVideoForm(); });
    nodes.viewButtons = [["list", "الفيديوهات"], ["calendar", "التقويم"]].map(function (pair) {
      var node = button("view", pair[1], function () { ui.view = pair[0]; applyView(); });
      node.dataset.value = pair[0];
      return node;
    });
    var viewSwitch = el("div", "view-switch", nodes.viewButtons);
    viewSwitch.setAttribute("role", "group");
    viewSwitch.setAttribute("aria-label", "طريقة العرض");

    nodes.filters = el("div", "filters");
    nodes.filters.setAttribute("role", "group");
    nodes.filters.setAttribute("aria-label", "تصفية الفيديوهات حسب المرحلة");
    nodes.announce = el("p", "visually-hidden");
    nodes.announce.setAttribute("aria-live", "polite");
    nodes.cards = el("ul", "cards");
    nodes.empty = el("p", "empty");
    nodes.older = button("button secondary older", "عرض الأقدم", function () { ui.older = true; renderList(); });
    nodes.listView = el("div", "list-view", [nodes.filters, nodes.announce, nodes.cards, nodes.empty, nodes.older]);
    nodes.calendarBody = el("div", "calendar");
    nodes.calendarView = el("div", "", [switcher, nodes.calendarBody]);
    nodes.videos = el("section", "videos", [el("h2", "visually-hidden", "الفيديوهات"), viewSwitch, nodes.listView, nodes.calendarView]);
    nodes.log = el("ul");
    nodes.activity = el("details", "activity", [el("summary", "", "آخر التحديثات"), nodes.log]);
    nodes.clientPart = el("div", "", [nodes.add, nodes.videos, nodes.activity]);
    nodes.folder = button("quiet-link", "رابط مجلد المواد", folderForm);
    fill(appView, [
      el("header", "top", [logo, nodes.title, nodes.under, el("div", "rail"), nodes.stale]),
      el("main", "", [nodes.missing, nodes.clientPart]),
      el("footer", "", [nodes.folder, button("lock-button", "قفل الصفحة على هذا الجهاز", lock)])
    ]);
    lockView.hidden = true;
    appView.hidden = false;
    nodes.title.focus({ preventScroll: true });
  }

  function moveMonth(step) {
    var index = nodes.months.indexOf(ui.month) + step;
    if (index < 0 || index >= nodes.months.length) return;
    ui.month = nodes.months[index];
    ui.day = null;
    render();
    var used = step < 0 ? nodes.previous : nodes.next;
    if (used.disabled) (step < 0 ? nodes.next : nodes.previous).focus();
  }

  function renderHeader() {
    var client = state.client;
    fill(nodes.under, [
      client ? nameNode("p", "client-name", client.name) : null,
      el("p", "hello", [avatar(person), el("span", "", ["مرحبًا، ", el("bdi", "", person)]), button("rename", "تغيير الاسم", nameForm)]),
      client && client.demo ? el("p", "demo", "بيانات توضيحية للعرض فقط") : null
    ]);
    nodes.folder.hidden = !(client && isOwner());
    nodes.missing.hidden = Boolean(client);
    nodes.missing.textContent = client ? "" : you("يُرجى فتح الرابط الخاص بكم.", "يُرجى فتح الرابط الخاص بك.");
  }

  function mark(kind) {
    var node = el("span", "mark " + kind);
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function textBlock(label, text, className) {
    return text ? el("div", "block" + (className ? " " + className : ""), [el("p", "block-label", label), el("p", "text", el("bdi", "", text))]) : null;
  }
  function briefBlock(v) { return textBlock(FIELD_LABELS.brief, (v.brief || "").trim()); }
  function canEdit(v) { return isOwner() || T.isOpen(v); }
  function watch(v, className) {
    /* only once a version has reached the client */
    var sent = v.status === "client_review" || v.status === "delivered" || (v.status === "editing" && Boolean(v.feedback));
    var url = sent ? T.safeUrl(v.url) : null;
    return url ? link(url, className, "مشاهدة الفيديو", "مشاهدة الفيديو: " + v.name) : null;
  }
  function stagePill(v) { return el("span", "pill " + v.status, T.stageLabel(v)); }

  /* ---------- the card ---------- */

  function steps(v) {
    var at = T.stageNumber(v.status);
    if (!at) return null;
    var node = el("div", "steps", T.STEP_LABELS.map(function (label, i) {
      return el("span", i < at - 1 ? "on" : i === at - 1 ? "on now" : "", label);
    }));
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", "المرحلة " + at + " من " + T.STAGES.length + ": " + T.stageLabel(v));
    return node;
  }

  function weekday(iso, time) { return weekDate.format(T.parseISO(iso)) + (time ? " · " + T.timeText(time) : ""); }
  function waitingText() { return " · " + you("بانتظار تأكيد كريم", "بانتظار تأكيدك"); }

  function deliveryLines(v) {
    if (v.status === "cancelled") return [];
    if (v.status === "delivered") return [el("p", "delivery", "تم التسليم" + (v.delivered ? ": " + weekday(v.delivered) : ""))];
    var due = T.delivery(v);
    if (!due.date) return [el("p", "delivery none", "لم يُحدَّد موعد تسليم الفيديو")];
    var late = overdue(v);
    var lines = [el("p", "delivery" + (late ? " late" : due.confirmed ? "" : " pending"),
      "موعد تسليم الفيديو: " + weekday(due.date, due.time) + (due.confirmed ? "" : waitingText()) +
      (late ? " · " + (v.due === state.today ? "متأخر عن موعد اليوم" : T.overdueText(T.daysBetween(v.due, state.today))) : ""))];
    if (due.confirmed && T.isPending(v)) {
      lines.push(el("p", "delivery pending", you("طلبتم", "طلب العميل") + " موعدًا آخر: " + weekday(v.wanted, v.wantedTime) +
        (isOwner() ? "" : waitingText())));
    }
    return lines;
  }

  function shootLine(v) {
    return v.status === "to_shoot" && v.shoot ? el("p", "delivery", "موعد التصوير: " + weekday(v.shoot, v.shootTime)) : null;
  }

  /* only while waiting for the material */
  function materialLine(v) {
    if (v.status !== "to_shoot") return null;
    if (!v.materialDate) return isOwner() ? el("p", "delivery none", "لم يحدّد العميل موعد رفع المواد بعد") : null;
    var late = v.materialDate < state.today || (v.materialDate === state.today && v.materialTime && v.materialTime <= state.now);
    return el("p", "delivery" + (late ? " late" : ""), "موعد رفع المواد: " + weekday(v.materialDate, v.materialTime) + (late ? " · متأخر" : ""));
  }

  function lastLine(v) {
    var step = T.lastStep(v, state.role);
    if (!step) return null;
    var said = when(v.movedAt);
    return el("p", "last", [avatar(step.who), el("span", "", [step.named ? step.what + ": " : step.what,
      step.named ? el("bdi", "", step.who) : null, said ? " · " : null, said])]);
  }

  function stageButton(v, action) {
    var spec = {
      material: ["button primary", "رفعتُ المواد", function () { linkForm(v.id, "material"); }],
      arrived: ["button secondary", "وصلت المواد", function () { linkForm(v.id, "material"); }],
      start: ["button primary", "بدء المونتاج", function (node) { startEditing(v.id, node); }],
      send: ["button primary", "إرسال الفيديو للعميل", function () { linkForm(v.id, "send"); }],
      approve: ["button primary", "اعتماد", function () { reviewForm(v.id, "approve"); }],
      changes: ["button", "طلب تعديل", function () { reviewForm(v.id, "changes"); }]
    }[action];
    return button(spec[0], spec[1], spec[2], spec[1] + ": " + v.name);
  }

  function materialAnchor(v) {
    var material = T.materialLink(state.client, v);
    return material ? link(material.url, "card-link", "مواد التصوير", "مواد التصوير: " + v.name) : null;
  }

  var STEP_STATES = { done: "تمّ", now: "الآن", next: "لاحقًا" };

  function stepList(v) {
    var links = { shot: materialAnchor(v), client_review: watch(v, "card-link") };
    var cancelled = v.status === "cancelled";
    return el("div", "video-steps", [
      el("h4", "", "خطوات الفيديو"),
      el("ol", "", T.videoSteps(v, state.today).map(function (step) {
        var mark = el("span", "tick");
        mark.setAttribute("aria-hidden", "true");
        return el("li", cancelled ? "vstep off" : "vstep " + step.state, [
          cancelled ? null : mark,
          el("span", "vstep-name", step.label),
          cancelled ? null : el("span", "visually-hidden", STEP_STATES[step.state]),
          step.date ? el("span", "vstep-date", dateTime(step.date, step.time)) : null,
          links[step.key] || null
        ]);
      }))
    ]);
  }

  function detailsBlock(v) {
    return el("div", "details", [
      briefBlock(v),
      stepList(v),
      textBlock("ملاحظات", v.notes),
      v.createdName ? el("p", "added", [avatar(v.createdName), el("span", "", ["أضافه: ", el("bdi", "", v.createdName)])]) : null,
      commentsBlock(v),
      canEdit(v) ? button("button secondary", "تعديل", function () { editVideoForm(v.id); }, "تعديل " + v.name) : null
    ]);
  }

  function card(v) {
    var mine = T.turnOf(v.status) === state.role;
    var turn = T.turnText(v, state.role);
    var watched = v.status === "client_review" || v.status === "delivered";
    var buttons = T.actions(v, state.role).map(function (a) { return stageButton(v, a); });
    /* the reviewer watches first, then decides */
    var toWatch = watched && mine ? watch(v, "button") : null;
    if (toWatch) buttons.unshift(toWatch);
    if (v.status === "to_shoot") {
      var dateText = v.materialDate ? "تغيير موعد رفع المواد" : "تحديد موعد رفع المواد";
      buttons.push(button(isOwner() ? "button secondary" : "button", dateText, function () { materialDateForm(v.id); }, dateText + ": " + v.name));
    }
    var confirm = isOwner() && T.isPending(v)
      ? button("button secondary small", "تأكيد الموعد", function (node) { confirmDate(v.id, node); }, "تأكيد موعد " + v.name) : null;
    var side = [watched && !mine ? watch(v, "card-link") : null,
      isOwner() && (v.status === "shot" || v.status === "editing") ? materialAnchor(v) : null, confirm].filter(Boolean);

    var details = detailsBlock(v);
    details.id = "details-" + v.id;
    details.hidden = !expanded[v.id];
    var toggle = button("toggle", "التفاصيل والتعليقات (" + commentsOf(v.id).length + ")", function () {
      expanded[v.id] = !expanded[v.id];
      details.hidden = !expanded[v.id];
      toggle.setAttribute("aria-expanded", String(Boolean(expanded[v.id])));
      if (expanded[v.id]) composer(v.id).grow();
    });
    toggle.setAttribute("aria-expanded", String(Boolean(expanded[v.id])));
    toggle.setAttribute("aria-controls", details.id);
    toggles[v.id] = toggle;

    var node = el("li", "card" + (mine ? " mine" : "") + (v.status === "cancelled" ? " is-cancelled" : ""), [
      el("div", "card-head", [nameNode("h3", "video-name", v.name), stagePill(v)]),
      steps(v),
      turn ? el("p", "turn-line", turn) : null,
      shootLine(v),
      materialLine(v),
      deliveryLines(v),
      v.status === "editing" ? textBlock(FIELD_LABELS.feedback, v.feedback, "feedback") : null,
      lastLine(v),
      buttons.length ? el("div", "actions", buttons) : null,
      side.length ? el("div", "links", side) : null,
      toggle,
      details
    ].reduce(function (all, part) { return all.concat(part || []); }, []));
    cardNodes[v.id] = node;
    return node;
  }

  /* from the calendar: show the video's card, open, in the list */
  function openCard(id) {
    var video = findVideo(state, id);
    if (!video) return;
    expanded[id] = true;
    ui.view = "list";
    ui.filter = "all";
    if (T.isOld(video, state.today)) ui.older = true;
    renderList();
    applyView();
    composer(id).grow();
    reveal(cardNodes[id], "start");
    toggles[id].focus({ preventScroll: true });
  }

  function renderList() {
    var counts = T.stageCounts(state.videos);
    if (!counts.some(function (c) { return c.status === ui.filter; })) ui.filter = "all";
    fill(nodes.filters, counts.map(function (c) {
      var label = c.status === "all" ? "الكل" : T.statusLabel(c.status);
      var node = button("filter", [el("span", "", label), el("span", "count", String(c.count))], function () {
        ui.filter = c.status;
        renderList();
        nodes.announce.textContent = T.videoCountText(nodes.cards.children.length);
        var again = Array.prototype.filter.call(nodes.filters.children, function (b) { return b.dataset.value === c.status; })[0];
        if (again) again.focus();
      });
      node.dataset.value = c.status;
      node.setAttribute("aria-pressed", String(c.status === ui.filter));
      return node;
    }));
    var matching = T.orderVideos(state.videos, state.role).filter(function (v) { return ui.filter === "all" || v.status === ui.filter; });
    var list = matching.filter(function (v) { return ui.older || !T.isOld(v, state.today); });
    /* redrawing moves the composers, so give focus back to the one being typed in */
    var active = document.activeElement;
    stamps = [];
    toggles = {};
    cardNodes = {};
    fill(nodes.cards, list.map(card));
    if (active && active.className === "comment-input" && document.activeElement !== active) active.focus();
    nodes.older.hidden = list.length === matching.length;
    nodes.empty.textContent = matching.length ? "" : ui.filter === "all"
      ? "لا توجد فيديوهات بعد. " + you("اضغطوا", "اضغط") + " «إضافة فيديو»." : "لا توجد فيديوهات في هذه المرحلة.";
    nodes.empty.hidden = matching.length > 0;
  }

  var WEEKDAYS = [["سبت", "السبت"], ["أحد", "الأحد"], ["اثنين", "الاثنين"], ["ثلاثاء", "الثلاثاء"],
    ["أربعاء", "الأربعاء"], ["خميس", "الخميس"], ["جمعة", "الجمعة"]];

  function renderCalendar() {
    var events = T.calendarEvents(state.videos, ui.month);
    if (!ui.day || ui.day.slice(0, 7) !== ui.month) ui.day = T.pickDay(events, state.today);
    var dayButtons = [];
    var details = el("div", "day-details");
    details.setAttribute("aria-live", "polite");

    function happening(item) {
      var v = item.video;
      var note = item.kind !== "delivery" ? "" : overdue(v) ? " · متأخر" : T.delivery(v).confirmed ? "" : waitingText();
      return el("li", "kind" + (note && overdue(v) ? " late" : ""), [mark(item.kind),
        el("span", "", T.KIND_LABELS[item.kind] + (item.time ? " · " + T.timeText(item.time) : "") + note)]);
    }
    /* one entry per video: its name, then what happens to it that day */
    function dayVideos(list) {
      var ids = list.map(function (i) { return i.video.id; }).filter(function (id, n, all) { return all.indexOf(id) === n; });
      return el("ul", "day-videos", ids.map(function (id) {
        var items = list.filter(function (i) { return i.video.id === id; });
        return el("li", "", [
          button("day-video", el("bdi", "", items[0].video.name), function () { openCard(id); }),
          el("ul", "", items.map(happening))
        ]);
      }));
    }

    function renderDetails() {
      dayButtons.forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.date === ui.day)); });
      if (!ui.day) {
        fill(details, [el("p", "empty", "لا توجد مواعيد في هذا الشهر. " + you("اضغطوا", "اضغط") + " على أي يوم لإضافة فيديو فيه.")]);
        return;
      }
      var list = events[ui.day] || [];
      var day = ui.day;
      fill(details, [
        el("h3", "", weekDate.format(T.parseISO(day))),
        list.length ? dayVideos(list) : el("p", "empty", "لا توجد مواعيد في هذا اليوم."),
        button("button", "إضافة فيديو في هذا اليوم", function () { addVideoForm(day); })
      ]);
    }

    function dayCell(iso) {
      if (!iso) return el("td");
      var list = events[iso] || [];
      var kinds = T.KINDS.filter(function (k) { return list.some(function (i) { return i.kind === k; }); });
      var node = button("day" + (list.length ? " busy" : ""), [
        el("span", "number", String(Number(iso.slice(8)))),
        el("span", "marks", kinds.map(mark))
      ], function () { ui.day = iso; renderDetails(); reveal(details, "nearest"); });
      node.dataset.date = iso;
      node.setAttribute("aria-label", weekDate.format(T.parseISO(iso)) + (iso === state.today ? " (اليوم)" : "") + ": " +
        (list.length ? list.map(function (i) { return T.KIND_LABELS[i.kind] + " «" + i.video.name + "»" + (i.time ? " " + T.timeText(i.time) : ""); }).join("، ") : "لا توجد مواعيد"));
      if (iso === state.today) node.setAttribute("aria-current", "date");
      dayButtons.push(node);
      return el("td", "", node);
    }

    var table = el("table", "", [
      el("caption", "visually-hidden", "تقويم " + monthName.format(T.parseISO(ui.month))),
      el("thead", "", el("tr", "", WEEKDAYS.map(function (d) {
        var th = el("th", "", d[0]);
        th.scope = "col";
        th.abbr = d[1];
        return th;
      }))),
      el("tbody", "", T.calendarGrid(ui.month).map(function (week) { return el("tr", "", week.map(dayCell)); }))
    ]);
    var present = T.KINDS.filter(function (k) {
      return Object.keys(events).some(function (iso) { return events[iso].some(function (i) { return i.kind === k; }); });
    });
    fill(nodes.calendarBody, [
      el("div", "calendar-grid", [
        table,
        present.length ? el("ul", "legend", present.map(function (k) { return el("li", "", [mark(k), T.KIND_LABELS[k]]); })) : null
      ]),
      details
    ]);
    renderDetails();
  }

  function applyView() {
    nodes.viewButtons.forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.value === ui.view)); });
    nodes.listView.hidden = ui.view !== "list";
    nodes.calendarView.hidden = ui.view !== "calendar";
  }

  function renderActivity() {
    nodes.activity.hidden = !state.log.length;
    fill(nodes.log, state.log.map(function (entry) {
        var name = entry.person || (entry.by === "owner" ? "كريم" : "العميل");
        var at = Date.parse(entry.at);
        return el("li", "", [
          avatar(name),
          el("div", "", [
            el("p", "comment-head", [
              el("strong", "", el("bdi", "", name)),
              entry.by === "owner" ? el("span", "xmp", "XMP") : null,
              isNaN(at) ? null : el("span", "when-said", logTime.format(at))
            ]),
            el("p", "text", el("bdi", "", entry.text))
          ])
        ]);
    }));
  }

  function render() {
    if (!state || !nodes.title) return;
    renderHeader();
    nodes.clientPart.hidden = !state.client;
    if (!state.client) return;
    nodes.months = T.monthList(state.today, state.months, state.videos);
    if (nodes.months.indexOf(ui.month) < 0) ui.month = state.today.slice(0, 7);
    var index = nodes.months.indexOf(ui.month);
    nodes.monthLabel.textContent = monthName.format(T.parseISO(ui.month));
    nodes.previous.disabled = index <= 0;
    nodes.next.disabled = index >= nodes.months.length - 1;
    renderList();
    renderCalendar();
    applyView();
    renderActivity();
  }

  /* ---------- lock screen and refresh ---------- */

  function setBusy(on) {
    saving = on;
    submit.disabled = on;
    input.readOnly = on;
    submit.textContent = on ? "جارٍ فتح المتابعة…" : "عرض المتابعة";
  }

  var pending = null;
  /* attempts: [{code, source: "hash" | "stored" | "form"}] tried in order */
  async function unlock(attempts) {
    if (saving || !attempts.length) return;
    setBusy(true);
    message.textContent = "";
    retry.hidden = true;
    var failure = null;
    for (var i = 0; i < attempts.length; i++) {
      var attempt = attempts[i];
      var tried = T.normalizeCode(attempt.code);
      var result = tried ? await call("load", {}, tried) : { ok: false, error: "auth" };
      if (attempt.source === "hash" && result.error !== "network") history.replaceState(null, "", location.pathname + location.search);
      if (result.ok) {
        code = tried;
        keep(storeKey(result.state.role), tried);
        keep(PERSON_KEY, person);
        input.value = "";
        setBusy(false);
        state = null;
        appView.replaceChildren();
        apply(result.state);
        return;
      }
      if (result.error !== "auth") { failure = result; break; }
      if (attempt.source === "stored") forget(attempt.key);
      else failure = result;
    }
    setBusy(false);
    if (failure) message.textContent = errorText(failure);
    if (failure && failure.error !== "auth") { pending = attempts; retry.hidden = false; }
    input.focus();
  }

  function start() {
    person = (stored(PERSON_KEY) || "").trim().slice(0, 40);
    nameInput.value = person;
    if (!globalThis.TRACKER_API) {
      message.textContent = "الصفحة غير مفعّلة بعد.";
      nameInput.disabled = true;
      input.disabled = true;
      submit.disabled = true;
      return;
    }
    var attempts = [];
    var hash = location.hash.slice(1);
    if (hash) {
      try { hash = decodeURIComponent(hash); } catch (e) { /* use as is */ }
      attempts.push({ code: hash, source: "hash" });
    }
    [storeKey("client"), storeKey("owner")].forEach(function (key) {
      var value = stored(key);
      if (value) attempts.push({ code: value, source: "stored", key: key });
    });
    if (person) { unlock(attempts); return; }
    /* first visit: keep the code from the link, ask only for the name */
    if (attempts.length) {
      input.value = attempts[0].code;
      history.replaceState(null, "", location.pathname + location.search);
    }
  }

  function lock() {
    closeDialog();
    forget(storeKey("client"));
    forget(storeKey("owner"));
    requestNumber += 1;
    code = "";
    state = null;
    seen = "";
    nodes = {};
    composers = {};
    expanded = {};
    toggles = {};
    cardNodes = {};
    ui.older = false;
    stamps = [];
    appView.replaceChildren();
    appView.hidden = true;
    lockView.hidden = false;
    nameInput.value = person;
    message.textContent = "";
    retry.hidden = true;
    input.focus();
  }

  function typing() {
    var active = document.activeElement;
    return Boolean(active && active.className === "comment-input") ||
      Object.keys(composers).some(function (id) { return composers[id].busy; });
  }

  /* never while a form is open, a comment is being typed or something is being saved */
  async function refresh(forced) {
    tick();
    if (!code || !state || saving || dialog.open || typing()) return;
    if (!forced && (document.visibilityState !== "visible" || Date.now() - lastRefresh < 3000)) return;
    lastRefresh = Date.now();
    var number = ++requestNumber;
    var result = await call("load");
    if (number !== requestNumber || saving || dialog.open || typing() || !state) return;
    if (result.ok) {
      nodes.stale.textContent = "";
      apply(result.state);
    } else if (result.error === "auth") {
      var text = errorText(result);
      lock();
      message.textContent = text;
    } else {
      nodes.stale.textContent = "تعذّر تحديث البيانات. سنحاول مرة أخرى.";
    }
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var name = nameInput.value.trim();
    if (!name) {
      message.textContent = "اكتبوا اسمكم أولًا.";
      nameInput.focus();
      return;
    }
    person = name;
    unlock([{ code: input.value, source: "form" }]);
  });
  nameInput.addEventListener("input", function () { byId("person-limit").textContent = limitText(nameInput, 40, false); });
  retry.addEventListener("click", function () { if (pending) unlock(pending); });
  window.addEventListener("focus", function () { refresh(false); });
  document.addEventListener("visibilitychange", function () { refresh(false); });
  window.addEventListener("hashchange", function () { if (location.hash && !lockView.hidden) start(); });
  setInterval(function () { refresh(false); }, 60000);
  start();
})();
