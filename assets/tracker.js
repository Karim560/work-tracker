/* XMP client tracker: pure functions, exposed on globalThis.XMPTracker (no DOM here). */
(function () {
  "use strict";

  var STAGES = ["to_shoot", "shot", "editing", "client_review", "delivered"];
  var STATUSES = STAGES.concat("cancelled");
  var STATUS_LABELS = {
    to_shoot: "التصوير", shot: "المواد مرفوعة", editing: "المونتاج", client_review: "المراجعة",
    delivered: "تم التسليم", cancelled: "ملغى"
  };
  /* the dates of a card, in step order */
  var KINDS = ["shoot", "material", "delivery", "delivered"];
  var KIND_LABELS = {
    shoot: "موعد التصوير", material: "موعد رفع المواد", delivery: "موعد تسليم الفيديو", delivered: "تم التسليم"
  };
  var STEP_LABELS = ["التصوير", "المواد", "المونتاج", "المراجعة", "التسليم"];
  var OLD_AFTER_DAYS = 30;

  function statusLabel(status) { return STATUS_LABELS[status] || status; }
  function hasChanges(v) { return v.status === "editing" && Boolean(v.feedback); }
  function stageLabel(v) { return hasChanges(v) ? "المونتاج · تعديلات" : statusLabel(v.status); }
  /* 1 to 5; 0 for a cancelled video */
  function stageNumber(status) { return STAGES.indexOf(status) + 1; }

  function turnOf(status) {
    return { to_shoot: "client", shot: "owner", editing: "owner", client_review: "client" }[status] || null;
  }
  function turnText(v, role) {
    var turn = turnOf(v.status);
    if (!turn) return "";
    var task = hasChanges(v) ? "تنفيذ التعديلات"
      : { to_shoot: "التصوير ورفع المواد", shot: "بدء المونتاج", editing: "المونتاج", client_review: "مراجعة الفيديو" }[v.status];
    var who = turn === role ? (role === "owner" ? "دورك" : "دوركم") : "الدور على " + (turn === "owner" ? "كريم" : "العميل");
    return who + ": " + task;
  }
  /* the buttons the viewer gets on a card; "arrived" is Karim's way past stage 1 */
  function actions(v, role) {
    if (v.status === "to_shoot") return role === "owner" ? ["arrived"] : ["material"];
    if (turnOf(v.status) !== role) return [];
    return { shot: ["start"], editing: ["send"], client_review: ["approve", "changes"] }[v.status];
  }

  /* what the last stage change was and who made it; null for rows from before it was recorded.
     named: the line reads "what: who", otherwise "what" says it all */
  function lastStep(v, role) {
    if (!v.movedAt) return null;
    var what = {
      /* moved back: somebody else moved it, or it already carries a link from a later stage */
      to_shoot: v.movedBy === v.createdBy && v.movedName === v.createdName && !v.materialUrl && !v.url ? "إضافة الفيديو" : "الإعادة إلى التصوير",
      shot: "رفع المواد",
      editing: v.feedback ? "طلب التعديلات" : "بدء المونتاج",
      client_review: role === "owner" ? "أُرسل الفيديو إلى العميل" : "أرسل كريم الفيديو",
      delivered: v.movedBy === "client" ? "اعتماد الفيديو" : "تسليم الفيديو",
      cancelled: "إلغاء الفيديو"
    }[v.status];
    return { what: what, who: v.movedName || (v.movedBy === "client" ? "العميل" : "كريم"), named: v.status !== "client_review" };
  }

  /* the one delivery date the page shows: the confirmed one, else the one asked for */
  function delivery(v) {
    if (v.due) return { date: v.due, time: v.dueTime || null, confirmed: true };
    if (v.wanted) return { date: v.wanted, time: v.wantedTime || null, confirmed: false };
    return { date: null, time: null, confirmed: false };
  }

  /* the five steps of the expanded card: {state: done|now|next, date, time} */
  function videoSteps(v, today) {
    var at = stageNumber(v.status) - 1, due = delivery(v);
    var dates = [
      [v.shoot, v.shootTime], [v.materialDate, v.materialTime], [], [],
      v.status === "delivered" && v.delivered ? [v.delivered] : [due.date, due.time]
    ];
    return ["التصوير", "رفع المواد", "المونتاج", "المراجعة", "تسليم الفيديو"].map(function (label, i) {
      var state = v.status === "delivered" || i < at ? "done" : i === at ? "now" : "next";
      /* a finished step never shows a date that has not come yet */
      var date = state === "done" && today && dates[i][0] > today ? null : dates[i][0] || null;
      return { key: STAGES[i], label: label, state: state, date: date, time: date ? dates[i][1] || null : null };
    });
  }

  function normalizeCode(code) { return String(code).toUpperCase().replace(/[^A-Z0-9]/g, ""); }
  function pad(n) { return String(n).padStart(2, "0"); }
  function localISO(date) { return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()); }
  function parseISO(iso) {
    var p = iso.split("-").map(Number);
    return new Date(p[0], p[1] - 1, p[2] || 1);
  }
  function daysBetween(from, to) {
    var a = from.split("-").map(Number), b = to.split("-").map(Number);
    return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
  }
  function addMonths(month, n) {
    var p = month.split("-").map(Number);
    var total = p[0] * 12 + p[1] - 1 + n;
    return Math.floor(total / 12) + "-" + pad(total % 12 + 1);
  }

  function isOpen(v) { return v.status !== "delivered" && v.status !== "cancelled"; }
  /* a due time today counts once it has passed (now: "HH:MM") */
  function isOverdue(v, today, now) {
    if (!v.due || !isOpen(v)) return false;
    return v.due < today || (v.due === today && Boolean(v.dueTime && now) && v.dueTime < now);
  }
  /* the client asked for a date or time that is not (or no longer) the confirmed one */
  function isPending(v) {
    return isOpen(v) && Boolean(v.wanted) && (v.wanted !== v.due || Boolean(v.wantedTime && v.wantedTime !== v.dueTime));
  }
  /* "23:00" -> "11:00 مساءً" */
  function timeText(time) {
    if (!time) return "";
    var p = time.split(":").map(Number);
    return (p[0] % 12 || 12) + ":" + pad(p[1]) + " " + (p[0] < 12 ? "صباحًا" : "مساءً");
  }

  /* Arabic counted noun: 1, 2, 3-10, 11-99, then round hundreds. */
  function arCount(n, forms) {
    if (n === 1) return forms.one;
    if (n === 2) return forms.two;
    var r = n % 100;
    if (r >= 3 && r <= 10) return n + " " + forms.few;
    if (r >= 11) return n + " " + forms.many;
    return n + " " + forms.other;
  }
  var DAY_LATE = { one: "يومًا واحدًا", two: "يومين", few: "أيام", many: "يومًا", other: "يوم" };
  var VIDEO = { one: "فيديو واحد", two: "فيديوان", few: "فيديوهات", many: "فيديو", other: "فيديو" };

  function overdueText(days) { return "متأخر " + arCount(days, DAY_LATE); }
  function videoCountText(n) { return n === 0 ? "لا توجد فيديوهات" : "المعروض: " + arCount(n, VIDEO); }

  var MINUTES = { one: "دقيقة", two: "دقيقتين", few: "دقائق", many: "دقيقة", other: "دقيقة" };
  var HOURS = { one: "ساعة", two: "ساعتين", few: "ساعات", many: "ساعة", other: "ساعة" };
  /* "الآن", "قبل ساعتين"; null once it is a day old (show the date instead) */
  function agoText(at, nowMs) {
    var minutes = Math.floor((nowMs - at) / 60000);
    if (!(minutes < 1440)) return null;
    if (minutes < 1) return "الآن";
    if (minutes < 60) return "قبل " + arCount(minutes, MINUTES);
    return "قبل " + arCount(Math.floor(minutes / 60), HOURS);
  }

  var LETTERS = { one: "حرف واحد", two: "حرفان", few: "أحرف", many: "حرفًا", other: "حرف" };
  function charCountText(n) { return arCount(n, LETTERS); }

  var AVATAR_COLOURS = 6;
  function avatar(name) {
    var letters = Array.from(String(name || "").trim());
    var sum = letters.reduce(function (n, c) { return (n * 31 + c.codePointAt(0)) % 100003; }, 0);
    return { initial: letters[0] || "؟", colour: sum % AVATAR_COLOURS };
  }

  /* a client deletes only what carries their own name; Karim deletes any */
  function canDeleteComment(comment, role, person) {
    return role === "owner" || (comment.by === "client" && comment.person === person);
  }

  /* the current month and the next twelve are always there, plus every month with data */
  function monthList(today, months, videos) {
    var current = today.slice(0, 7), set = {};
    var dates = [];
    (videos || []).forEach(function (v) { dates.push(v.month, v.shoot, v.materialDate, v.wanted, v.due, v.delivered); });
    Array.from({ length: 13 }, function (x, i) { return addMonths(current, i); })
      .concat((months || []).map(function (m) { return m.month; }))
      .concat(dates)
      .forEach(function (d) { if (/^\d{4}-\d{2}/.test(d || "")) set[d.slice(0, 7)] = true; });
    return Object.keys(set).sort();
  }

  /* the viewer's turn first, then the nearest date; delivered (newest first) and cancelled at the end */
  function orderVideos(videos, role) {
    function rank(v) {
      if (v.status === "cancelled") return 3;
      if (v.status === "delivered") return 2;
      return turnOf(v.status) === role ? 0 : 1;
    }
    function date(v) { return v.due ? v.due + (v.dueTime || "") : v.wanted ? v.wanted + (v.wantedTime || "") : "9999"; }
    return videos.slice().sort(function (a, b) {
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      return rank(a) === 2 ? String(b.delivered).localeCompare(String(a.delivered)) : date(a).localeCompare(date(b));
    });
  }

  /* the chips: all, the five stages, and cancelled only when there is one */
  function stageCounts(videos) {
    return ["all"].concat(STATUSES).map(function (s) {
      return { status: s, count: videos.filter(function (v) { return s === "all" || v.status === s; }).length };
    }).filter(function (c) { return c.status !== "cancelled" || c.count; });
  }

  /* delivered long enough ago to be folded away */
  function isOld(v, today) {
    return v.status === "delivered" && Boolean(v.delivered) && daysBetween(v.delivered, today) > OLD_AFTER_DAYS;
  }

  /* every dated item of the cards: {date, time, kind, video} */
  function datedItems(videos) {
    var out = [];
    function add(date, time, kind, video) {
      if (date) out.push({ date: date, time: time || null, kind: kind, video: video });
    }
    videos.forEach(function (v) {
      if (v.status === "cancelled") return;
      add(v.shoot, v.shootTime, "shoot", v);
      add(v.materialDate, v.materialTime, "material", v);
      if (v.status === "delivered") { add(v.delivered, null, "delivered", v); return; }
      var due = delivery(v);
      add(due.date, due.time, "delivery", v);
    });
    return out.sort(function (a, b) { return a.date.localeCompare(b.date) || (a.time || "99:99").localeCompare(b.time || "99:99") || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind); });
  }

  function calendarEvents(videos, month) {
    var days = {};
    datedItems(videos).forEach(function (item) {
      if (item.date.slice(0, 7) === month) (days[item.date] = days[item.date] || []).push(item);
    });
    return days;
  }

  /* weeks of 7 cells (ISO date or null), Saturday first */
  function calendarGrid(month) {
    var p = month.split("-").map(Number);
    var offset = (new Date(p[0], p[1] - 1, 1).getDay() + 1) % 7;
    var length = new Date(p[0], p[1], 0).getDate();
    var cells = [];
    for (var i = 0; i < offset; i++) cells.push(null);
    for (var d = 1; d <= length; d++) cells.push(month + "-" + pad(d));
    while (cells.length % 7) cells.push(null);
    var weeks = [];
    for (var k = 0; k < cells.length; k += 7) weeks.push(cells.slice(k, k + 7));
    return weeks;
  }

  /* today if it has events, else the next event day, else the first one */
  function pickDay(events, today) {
    var days = Object.keys(events).sort();
    return days.filter(function (d) { return d >= today; })[0] || days[0] || null;
  }

  function safeUrl(url) {
    if (typeof url !== "string") return null;
    try {
      var u = new URL(url);
      return u.protocol === "https:" ? u.href : null;
    } catch (e) {
      return null;
    }
  }

  /* a video's own link wins over the client's shared folder */
  function materialLink(client, video) {
    var own = safeUrl(video.materialUrl);
    if (own) return { url: own, own: true };
    var shared = safeUrl(client && client.materialUrl);
    return shared ? { url: shared, own: false } : null;
  }

  /* only the fields that differ from what the form opened with */
  function changedFields(before, after) {
    var out = {};
    Object.keys(after).forEach(function (key) {
      if (after[key] !== before[key]) out[key] = after[key];
    });
    return out;
  }

  /* after a conflict: untouched inputs take the new value, typed ones are kept */
  function rebase(before, typed, fresh) {
    var values = {}, clashes = [];
    Object.keys(typed).forEach(function (key) {
      var touched = typed[key] !== before[key];
      values[key] = touched ? typed[key] : fresh[key];
      if (touched && fresh[key] !== before[key] && fresh[key] !== typed[key]) clashes.push(key);
    });
    return { values: values, clashes: clashes };
  }

  globalThis.XMPTracker = {
    STAGES: STAGES, STEP_LABELS: STEP_LABELS, STATUSES: STATUSES, delivery: delivery, videoSteps: videoSteps, KINDS: KINDS, KIND_LABELS: KIND_LABELS,
    statusLabel: statusLabel, stageLabel: stageLabel, stageNumber: stageNumber, turnOf: turnOf, turnText: turnText,
    actions: actions, lastStep: lastStep, timeText: timeText, agoText: agoText, avatar: avatar,
    canDeleteComment: canDeleteComment,
    normalizeCode: normalizeCode, localISO: localISO, parseISO: parseISO, daysBetween: daysBetween,
    addMonths: addMonths, isOpen: isOpen, isOverdue: isOverdue, isPending: isPending,
    overdueText: overdueText, charCountText: charCountText, videoCountText: videoCountText, monthList: monthList,
    orderVideos: orderVideos, stageCounts: stageCounts, isOld: isOld, datedItems: datedItems,
    calendarEvents: calendarEvents, calendarGrid: calendarGrid, pickDay: pickDay,
    safeUrl: safeUrl, materialLink: materialLink, changedFields: changedFields, rebase: rebase
  };
})();
